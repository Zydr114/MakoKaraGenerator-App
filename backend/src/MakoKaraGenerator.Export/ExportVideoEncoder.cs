using System.Collections.Concurrent;
using System.ComponentModel;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using CliWrap;
using CliWrap.Buffered;

namespace MakoKaraGenerator.Export;

/// <summary>导出预设可选择的视频编码后端。</summary>
public enum ExportVideoEncoder
{
    /// <summary>按平台优先级选择可用的硬件编码器，失败时使用软件编码。</summary>
    Auto,
    /// <summary>使用预设指定的软件编码器。</summary>
    Software,
    /// <summary>NVIDIA NVENC 编码器。</summary>
    Nvenc,
    /// <summary>Linux VAAPI 编码器。</summary>
    Vaapi,
    /// <summary>Intel Quick Sync Video 编码器。</summary>
    Qsv,
    /// <summary>AMD Advanced Media Framework 编码器。</summary>
    Amf,
}

/// <summary>按预设用单帧实编码探测 FFmpeg 和当前驱动支持的硬件编码器。</summary>
public static class HardwareEncoderProbe
{
    private static readonly byte[] ProbeFrame = new byte[256 * 256 * 4];
    internal static readonly TimeSpan DefaultProbeTimeout = TimeSpan.FromSeconds(8);
    private sealed record MemoryProbeCacheEntry(string? DiskCacheKey, long CreatedUnixSeconds, IReadOnlyList<ExportVideoEncoder> Encoders);
    private static readonly ConcurrentDictionary<string, MemoryProbeCacheEntry> Cache =
        new(OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
    private const long HardwareSuccessCacheTtlSeconds = 86_400;
    private const long SoftwareOnlyCacheTtlSeconds = 300;
    internal static Func<long> UtcUnixSecondsProvider { get; set; } = static () => DateTimeOffset.UtcNow.ToUnixTimeSeconds();

    /// <summary>清除指定 FFmpeg 路径的内存与磁盘硬件编码能力缓存（如实际打开硬件编码失败后触发重新探测）。</summary>
    public static void InvalidateCache(string ffmpegPath)
    {
        if (string.IsNullOrWhiteSpace(ffmpegPath))
            return;
        foreach (var format in Enum.GetValues<ExportVideoFormat>())
            InvalidateCache(ffmpegPath, format);
    }

    internal static void InvalidateCache(string ffmpegPath, ExportVideoFormat format)
    {
        Cache.TryRemove(MemoryKey(ffmpegPath, format), out _);
        ExportVideoEncoder[] candidates = DefaultCandidates();
        if (TryBuildDiskCacheKey(ffmpegPath, format, candidates) is { } key)
        {
            try
            {
                string path = DiskCachePath(key);
                if (File.Exists(path)) File.Delete(path);
            }
            catch { }
        }
    }

    private static string MemoryKey(string ffmpegPath, ExportVideoFormat format) =>
        format.Profile().Id + "|" + ffmpegPath;

    private static ExportVideoEncoder[] DefaultCandidates() => OperatingSystem.IsWindows()
        ? [ExportVideoEncoder.Nvenc, ExportVideoEncoder.Amf, ExportVideoEncoder.Qsv]
        : OperatingSystem.IsLinux() ? [ExportVideoEncoder.Nvenc, ExportVideoEncoder.Vaapi, ExportVideoEncoder.Qsv] : [];

    /// <summary>按平台优先级返回通过实测的硬件编码器，末尾附上已编入 FFmpeg 的 libx264。</summary>
    public static Task<IReadOnlyList<ExportVideoEncoder>> ProbeWorkingAsync(string ffmpegPath, CancellationToken ct)
        => ProbeWorkingAsync(ffmpegPath, null, ct);

    /// <summary>复用已有的 FFmpeg 编码器列表探测硬件支持。</summary>
    public static Task<IReadOnlyList<ExportVideoEncoder>> ProbeWorkingAsync(string ffmpegPath, string? encodersOutput, CancellationToken ct)
        => ProbeWorkingAsync(ffmpegPath, encodersOutput, ExportVideoFormat.OpaqueMp4, ct);

    /// <summary>按预设独立探测各硬件后端，并附上实际编入 FFmpeg 的对应软件编码器。</summary>
    public static Task<IReadOnlyList<ExportVideoEncoder>> ProbeWorkingAsync(string ffmpegPath, string? encodersOutput,
        ExportVideoFormat format, CancellationToken ct)
        => ProbeWorkingAsync(ffmpegPath, encodersOutput, format, DefaultCandidates(), DefaultProbeTimeout, ct);

    internal static Task<IReadOnlyList<ExportVideoEncoder>> ProbeWorkingAsync(string ffmpegPath, string? encodersOutput,
        ExportVideoEncoder[] candidates, TimeSpan probeTimeout, CancellationToken ct)
        => ProbeWorkingAsync(ffmpegPath, encodersOutput, ExportVideoFormat.OpaqueMp4, candidates, probeTimeout, ct);

    private static async Task<IReadOnlyList<ExportVideoEncoder>> ProbeWorkingAsync(string ffmpegPath, string? encodersOutput,
        ExportVideoFormat format, ExportVideoEncoder[] candidates, TimeSpan probeTimeout, CancellationToken ct)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(ffmpegPath);
        ct.ThrowIfCancellationRequested();

        var profile = format.Profile();
        string cacheKey = MemoryKey(ffmpegPath, format);
        long now = UtcUnixSecondsProvider();
        bool allowDiskCache = encodersOutput is null;
        string? diskCacheKey = allowDiskCache ? TryBuildDiskCacheKey(ffmpegPath, format, candidates) : null;
        if (Cache.TryGetValue(cacheKey, out var cached))
        {
            bool keyMatches = !allowDiskCache || string.Equals(cached.DiskCacheKey, diskCacheKey, StringComparison.Ordinal);
            if (keyMatches && IsCacheEntryFresh(cached.CreatedUnixSeconds, cached.Encoders, now))
                return cached.Encoders;
            Cache.TryRemove(new KeyValuePair<string, MemoryProbeCacheEntry>(cacheKey, cached));
        }

        if (diskCacheKey is not null && TryReadDiskCache(diskCacheKey, now) is { } diskCached)
        {
            var entry = new MemoryProbeCacheEntry(diskCacheKey, diskCached.CreatedUnixSeconds, diskCached.Encoders);
            Cache[cacheKey] = entry;
            return entry.Encoders;
        }

        if (encodersOutput is null)
        {
            var (listing, _) = await RunProbeAsync(ffmpegPath, ["-hide_banner", "-encoders"], probeTimeout, ct).ConfigureAwait(false);
            if (listing is not { ExitCode: 0 }) return [];
            encodersOutput = listing.StandardOutput;
        }

        var compiled = CompiledVideoEncoders(encodersOutput);

        var probes = candidates.Where(encoder => profile.SupportsHardware
                && compiled.Contains(FfmpegCommandLine.HardwareCodecName(profile, encoder)))
            .Select(async encoder =>
            {
                var (result, timedOut) = await RunProbeAsync(ffmpegPath, BuildProbeArguments(encoder, format: format), probeTimeout, ct, ProbeFrame)
                    .ConfigureAwait(false);
                return (Encoder: encoder, Working: result is { ExitCode: 0 }, TimedOut: timedOut);
            });
        var results = await Task.WhenAll(probes).ConfigureAwait(false);
        List<ExportVideoEncoder> working = [.. results.Where(result => result.Working).Select(result => result.Encoder)];
        if (compiled.Contains(profile.SoftwareEncoder)) working.Add(ExportVideoEncoder.Software);
        ct.ThrowIfCancellationRequested();
        var available = working.AsReadOnly();
        if (results.Any(result => result.TimedOut)) return available;
        long createdAt = UtcUnixSecondsProvider();
        if (diskCacheKey is not null) TryWriteDiskCache(diskCacheKey, available, createdAt);
        Cache[cacheKey] = new MemoryProbeCacheEntry(diskCacheKey, createdAt, available);
        return available;
    }

    internal static HashSet<string> CompiledVideoEncoders(string encodersOutput)
    {
        HashSet<string> compiled = new(StringComparer.Ordinal);
        using var reader = new StringReader(encodersOutput);
        while (reader.ReadLine() is { } line)
        {
            if (line.Split((char[]?)null, 3, StringSplitOptions.RemoveEmptyEntries) is [var flags, var name, ..]
                && flags.StartsWith('V'))
                compiled.Add(name);
        }

        return compiled;
    }

    private static bool IsCacheEntryFresh(long createdUnixSeconds, IReadOnlyList<ExportVideoEncoder> encoders, long nowUnixSeconds)
    {
        long ageSeconds = nowUnixSeconds - createdUnixSeconds;
        bool hasHardware = encoders.Any(static e => e != ExportVideoEncoder.Software);
        long ttl = hasHardware ? HardwareSuccessCacheTtlSeconds : SoftwareOnlyCacheTtlSeconds;
        return ageSeconds >= 0 && ageSeconds <= ttl;
    }

    private sealed record DiskProbeCacheEntry(string Key, long CreatedUnixSeconds, string[] Encoders);

    private static string? TryBuildDiskCacheKey(string ffmpegPath, ExportVideoFormat format, ExportVideoEncoder[] candidates)
    {
        try
        {
            string? resolved = ResolveExecutablePath(ffmpegPath);
            string identity = resolved is not null && File.Exists(resolved)
                ? $"{resolved}|{new FileInfo(resolved).Length}|{File.GetLastWriteTimeUtc(resolved).Ticks}"
                : ffmpegPath;
            string vaapi = OperatingSystem.IsLinux() ? TryFindLinuxVaapiDevice() : "";
            string raw = $"{format.Profile().Id}|{identity}|{vaapi}|{string.Join(',', candidates)}|{Environment.OSVersion}";
            return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(raw)));
        }
        catch { return null; }
    }

    private static string? ResolveExecutablePath(string executable)
    {
        if (Path.IsPathFullyQualified(executable)) return executable;
        string? pathEnv = Environment.GetEnvironmentVariable("PATH");
        if (string.IsNullOrWhiteSpace(pathEnv)) return null;
        foreach (string dir in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            string candidate = Path.Combine(dir, executable);
            if (File.Exists(candidate)) return candidate;
            if (OperatingSystem.IsWindows() && !executable.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                string withExe = candidate + ".exe";
                if (File.Exists(withExe)) return withExe;
            }
        }
        return null;
    }

    private static string DiskCachePath(string key)
        => Path.Combine(Path.GetTempPath(), $"makokara-hw-encoder-probe-v1-{key[..16]}.json");

    private static (System.Collections.ObjectModel.ReadOnlyCollection<ExportVideoEncoder> Encoders, long CreatedUnixSeconds)? TryReadDiskCache(string key, long nowUnixSeconds)
    {
        try
        {
            string path = DiskCachePath(key);
            if (!File.Exists(path)) return null;
            var entry = JsonSerializer.Deserialize<DiskProbeCacheEntry>(File.ReadAllText(path));
            if (entry is null || !string.Equals(entry.Key, key, StringComparison.Ordinal)) return null;
            List<ExportVideoEncoder> list = new(entry.Encoders.Length);
            foreach (string name in entry.Encoders)
            {
                if (!Enum.TryParse<ExportVideoEncoder>(name, out var parsed)) return null;
                list.Add(parsed);
            }
            var encoders = list.AsReadOnly();
            if (!IsCacheEntryFresh(entry.CreatedUnixSeconds, encoders, nowUnixSeconds)) return null;
            return (encoders, entry.CreatedUnixSeconds);
        }
        catch { return null; }
    }

    private static void TryWriteDiskCache(string key, IReadOnlyList<ExportVideoEncoder> encoders, long createdUnixSeconds)
    {
        try
        {
            string path = DiskCachePath(key);
            string temp = $"{path}.{Environment.ProcessId}.{Guid.NewGuid():N}.tmp";
            var entry = new DiskProbeCacheEntry(key, createdUnixSeconds,
                encoders.Select(static e => e.ToString()).ToArray());
            File.WriteAllText(temp, JsonSerializer.Serialize(entry));
            File.Move(temp, path, overwrite: true);
        }
        catch { /* 缓存写入失败不影响导出正确性。 */ }
    }

    internal static IReadOnlyList<string> BuildProbeArguments(ExportVideoEncoder encoder, string? vaapiDevicePath = null,
        ExportVideoFormat format = ExportVideoFormat.OpaqueMp4)
    {
        List<string> args = ["-hide_banner", "-nostdin", "-loglevel", "error"];
        if (encoder == ExportVideoEncoder.Vaapi)
            args.AddRange(["-vaapi_device", vaapiDevicePath ?? TryFindLinuxVaapiDevice()]);
        args.AddRange(["-f", "rawvideo", "-pix_fmt", FfmpegCommandLine.RawPixelFormat, "-s", "256x256", "-r", "25",
            "-i", "pipe:0", "-frames:v", "1", .. FfmpegCommandLine.HardwareEncodingArguments(format.Profile(), encoder, ExportQuality.Standard),
            "-f", "null", "-"]);
        return args;
    }

    /// <summary>保留显式选择，自动模式下优先使用通过探测的硬件编码器。</summary>
    public static Task<ExportVideoEncoder> ResolveBestAsync(string ffmpegPath, ExportVideoEncoder requested, CancellationToken ct)
        => ResolveBestAsync(ffmpegPath, ExportVideoFormat.OpaqueMp4, requested, ct);

    internal static async Task<ExportVideoEncoder> ResolveBestAsync(string ffmpegPath, ExportVideoFormat format,
        ExportVideoEncoder requested, CancellationToken ct, uint? windowsRenderVendorId = null)
    {
        if (!format.Profile().SupportsHardware) return ExportVideoEncoder.Software;
        if (requested != ExportVideoEncoder.Auto) return requested;
        var working = await ProbeWorkingAsync(ffmpegPath, null, format, ct).ConfigureAwait(false);
        return SelectWorking(working, windowsRenderVendorId);
    }

    internal static ExportVideoEncoder SelectWorking(IReadOnlyList<ExportVideoEncoder> working, uint? windowsRenderVendorId)
    {
        // Vulkan 与 FFmpeg 的设备排序没有对应关系。只优先采用同厂且通过当前格式实编码的后端。
        ExportVideoEncoder? preferred = windowsRenderVendorId switch
        {
            0x10DE => ExportVideoEncoder.Nvenc,
            0x1002 => ExportVideoEncoder.Amf,
            0x8086 => ExportVideoEncoder.Qsv,
            _ => null,
        };
        if (preferred is { } encoder && working.Contains(encoder)) return encoder;
        return working.Count > 0 ? working[0] : ExportVideoEncoder.Software;
    }

    /// <summary>返回首个 Linux DRM 渲染设备路径，缺省为 /dev/dri/renderD128。</summary>
    public static string TryFindLinuxVaapiDevice()
    {
        const string directory = "/dev/dri";
        const string defaultDevice = "/dev/dri/renderD128";
        if (!OperatingSystem.IsLinux() || File.Exists(defaultDevice) || !Directory.Exists(directory)) return defaultDevice;
        return Directory.EnumerateFiles(directory, "renderD*", new EnumerationOptions())
            .Order(StringComparer.Ordinal).FirstOrDefault() ?? defaultDevice;
    }

    private static async Task<(BufferedCommandResult? Result, bool TimedOut)> RunProbeAsync(string ffmpegPath,
        IReadOnlyList<string> args, TimeSpan probeTimeout, CancellationToken ct, byte[]? frame = null)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(probeTimeout);
        try
        {
            var command = Cli.Wrap(ffmpegPath).WithArguments(args).WithValidation(CommandResultValidation.None);
            if (frame is not null)
            {
                command = command.WithStandardInputPipe(PipeSource.Create(async (stream, token) =>
                {
                    try
                    {
                        await stream.WriteAsync(frame, token).ConfigureAwait(false);
                        await stream.FlushAsync(token).ConfigureAwait(false);
                    }
                    catch (IOException) { /* 编码器可能在读取输入前退出，以退出码为准。 */ }
                }));
            }
            return (await command.ExecuteBufferedAsync(timeout.Token).ConfigureAwait(false), false);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return (null, true);
        }
        catch (Win32Exception)
        {
            return (null, false);
        }
    }
}
