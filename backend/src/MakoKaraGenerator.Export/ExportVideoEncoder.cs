using System.Collections.Concurrent;
using System.ComponentModel;
using CliWrap;
using CliWrap.Buffered;

namespace MakoKaraGenerator.Export;

/// <summary>不透明 MP4 导出的 H.264 编码器。</summary>
public enum ExportVideoEncoder
{
    /// <summary>按平台优先级选择可用的硬件编码器，失败时使用软件编码。</summary>
    Auto,
    /// <summary>FFmpeg 的 libx264 软件编码器。</summary>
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

/// <summary>用单帧 H.264 编码探测 FFmpeg 和当前驱动支持的硬件编码器。</summary>
public static class HardwareEncoderProbe
{
    private static readonly ConcurrentDictionary<string, IReadOnlyList<ExportVideoEncoder>> Cache =
        new(OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);

    /// <summary>按平台优先级返回通过实测的硬件编码器，末尾附上已编入 FFmpeg 的 libx264。</summary>
    public static async Task<IReadOnlyList<ExportVideoEncoder>> ProbeWorkingAsync(string ffmpegPath, CancellationToken ct)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(ffmpegPath);
        ct.ThrowIfCancellationRequested();
        if (Cache.TryGetValue(ffmpegPath, out var cached)) return cached;

        var listing = await RunProbeAsync(ffmpegPath, ["-hide_banner", "-encoders"], ct).ConfigureAwait(false);
        if (listing is not { ExitCode: 0 }) return [];

        HashSet<string> compiled = new(StringComparer.Ordinal);
        using var reader = new StringReader(listing.StandardOutput);
        while (reader.ReadLine() is { } line)
        {
            if (line.Split((char[]?)null, 3, StringSplitOptions.RemoveEmptyEntries) is [var flags, var name, ..]
                && flags.StartsWith('V'))
                compiled.Add(name);
        }

        ExportVideoEncoder[] candidates = OperatingSystem.IsWindows()
            ? [ExportVideoEncoder.Nvenc, ExportVideoEncoder.Amf, ExportVideoEncoder.Qsv]
            : OperatingSystem.IsLinux() ? [ExportVideoEncoder.Nvenc, ExportVideoEncoder.Vaapi, ExportVideoEncoder.Qsv] : [];
        List<ExportVideoEncoder> working = [];
        foreach (var encoder in candidates)
        {
            if (!compiled.Contains(FfmpegCommandLine.HardwareCodecName(encoder))) continue;
            List<string> args = ["-hide_banner", "-nostdin", "-loglevel", "error"];
            if (encoder == ExportVideoEncoder.Vaapi)
                args.AddRange(["-vaapi_device", TryFindLinuxVaapiDevice()]);
            args.AddRange(["-f", "lavfi", "-i", "color=c=black:s=256x256:d=0.04:r=25", "-frames:v", "1"]);
            args.AddRange(FfmpegCommandLine.HardwareEncodingArguments(encoder, ExportQuality.Standard));
            args.AddRange(["-f", "null", "-"]);

            var result = await RunProbeAsync(ffmpegPath, args, ct).ConfigureAwait(false);
            if (result is { ExitCode: 0 }) working.Add(encoder);
        }
        if (compiled.Contains("libx264")) working.Add(ExportVideoEncoder.Software);
        ct.ThrowIfCancellationRequested();
        return Cache.GetOrAdd(ffmpegPath, working.AsReadOnly());
    }

    /// <summary>保留显式选择，自动模式下优先使用通过探测的硬件编码器。</summary>
    public static async Task<ExportVideoEncoder> ResolveBestAsync(string ffmpegPath, ExportVideoEncoder requested, CancellationToken ct)
    {
        if (requested != ExportVideoEncoder.Auto) return requested;
        var working = await ProbeWorkingAsync(ffmpegPath, ct).ConfigureAwait(false);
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

    private static async Task<BufferedCommandResult?> RunProbeAsync(string ffmpegPath, IReadOnlyList<string> args, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(3));
        try
        {
            return await Cli.Wrap(ffmpegPath).WithArguments(args).WithValidation(CommandResultValidation.None)
                .ExecuteBufferedAsync(timeout.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return null;
        }
        catch (Win32Exception)
        {
            return null;
        }
    }
}
