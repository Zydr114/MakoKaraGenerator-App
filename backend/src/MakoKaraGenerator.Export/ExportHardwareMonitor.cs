using System.ComponentModel;
using System.Globalization;
using System.Runtime.InteropServices;
using CliWrap;
using CliWrap.Buffered;

namespace MakoKaraGenerator.Export;

internal sealed partial class ExportHardwareMonitor : IDisposable, IAsyncDisposable
{
    private readonly CancellationTokenSource _stop = new();
    private readonly Task _sampling;
    private double _cpuPercent = double.NaN;
    private double _gpuPercent = double.NaN;

    internal ExportHardwareMonitor(uint? vendor, string? device, string? nvidiaSmi = null)
    {
        _sampling = Task.Run(() => Task.WhenAll(SampleCpuAsync(_stop.Token), SampleGpuAsync(vendor, device, nvidiaSmi, _stop.Token)));
    }

    internal double? CpuUtilizationPercent => AsNullable(Volatile.Read(ref _cpuPercent));
    internal double? GpuUtilizationPercent => AsNullable(Volatile.Read(ref _gpuPercent));

    private static double? AsNullable(double value) => double.IsNaN(value) ? null : value;

    private async Task SampleCpuAsync(CancellationToken token)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        var previous = ReadCpuTimes();
        while (await timer.WaitForNextTickAsync(token).ConfigureAwait(false))
        {
            var current = ReadCpuTimes();
            double percent = double.NaN;
            if (previous is { } start && current is { } end && end.Total > start.Total)
                percent = Math.Clamp(100d * (1d - (double)(end.Idle - start.Idle) / (end.Total - start.Total)), 0d, 100d);
            Volatile.Write(ref _cpuPercent, percent);
            previous = current;
        }
    }

    private static (long Total, long Idle)? ReadCpuTimes()
    {
        if (OperatingSystem.IsWindows())
            return GetSystemTimes(out long idle, out long kernel, out long user) != 0 ? (kernel + user, idle) : null;
        if (!OperatingSystem.IsLinux()) return null;
        try
        {
            using var reader = File.OpenText("/proc/stat");
            if (reader.ReadLine() is not { } line || !line.StartsWith("cpu ", StringComparison.Ordinal)) return null;
            string[] fields = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (fields.Length < 5) return null;
            long total = 0;
            long idleTime = 0;
            // guest / guest_nice are already included in user / nice.
            for (int i = 1; i < Math.Min(fields.Length, 9); i++)
            {
                if (!long.TryParse(fields[i], NumberStyles.None, CultureInfo.InvariantCulture, out long ticks)) return null;
                total += ticks;
                if (i is 4 or 5) idleTime += ticks;
            }
            return (total, idleTime);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return null; }
    }

    [LibraryImport("kernel32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static partial int GetSystemTimes(out long idle, out long kernel, out long user);

    private const uint Nvidia = 0x10de;
    private static readonly TimeSpan SampleInterval = TimeSpan.FromMilliseconds(1500);

    private async Task SampleGpuAsync(uint? vendor, string? device, string? nvidiaSmi, CancellationToken token)
    {
        if (OperatingSystem.IsLinux() && vendor != Nvidia && FindGpuCounter("/sys/class/drm", vendor) is { } counter)
        {
            using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
            do
            {
                try { Volatile.Write(ref _gpuPercent, ParsePercent(File.ReadAllText(counter))); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    Volatile.Write(ref _gpuPercent, double.NaN);
                    return;
                }
            } while (await timer.WaitForNextTickAsync(token).ConfigureAwait(false));
            return;
        }

        // 混合显卡机器不能把另一块 NVIDIA 卡的负载当作当前 Vulkan 设备的压力。
        if (vendor is not (null or Nvidia)) return;
        string executable = OperatingSystem.IsWindows() ? "nvidia-smi.exe" : "nvidia-smi";
        string? path = nvidiaSmi ?? Environment.GetEnvironmentVariable("PATH")?.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
            .Select(directory => Path.Combine(directory.Trim('"'), executable)).FirstOrDefault(File.Exists);
        if (path is null) return;

        try { await SampleNvidiaAsync(path, device, token).ConfigureAwait(false); }
        catch (Exception error) when (error is Win32Exception or IOException or UnauthorizedAccessException)
        {
            Volatile.Write(ref _gpuPercent, double.NaN);
        }
    }

    private async Task SampleNvidiaAsync(string path, string? device, CancellationToken token)
    {
        const string format = "--format=csv,noheader,nounits";
        bool tryStreaming = true;
        do
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(SampleInterval);
            try
            {
                var result = await Cli.Wrap(path)
                    .WithArguments(["--query-gpu=uuid,name,utilization.gpu", format])
                    .WithValidation(CommandResultValidation.None)
                    .ExecuteBufferedAsync(timeout.Token).ConfigureAwait(false);
                if (result.ExitCode != 0 || SelectNvidia(result.StandardOutput, device) is not { } selected) break;
                Volatile.Write(ref _gpuPercent, selected.Percent);
                if (tryStreaming)
                {
                    // 一次查询选定卡后以 UUID 绑定常驻采样进程。无循环支持、管道缓冲或超时均回退到单次采样。
                    tryStreaming = false;
                    timeout.CancelAfter(SampleInterval * 3);
                    await Cli.Wrap(path)
                        .WithArguments(["--id=" + selected.Uuid, "--query-gpu=utilization.gpu", format, "--loop-ms=1500"])
                        .WithStandardOutputPipe(PipeTarget.ToDelegate(line =>
                        {
                            Volatile.Write(ref _gpuPercent, ParsePercent(line));
                            timeout.CancelAfter(SampleInterval * 3);
                        }))
                        .WithValidation(CommandResultValidation.None)
                        .ExecuteAsync(timeout.Token).ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException) when (!token.IsCancellationRequested)
            {
                Volatile.Write(ref _gpuPercent, double.NaN);
            }
            await Task.Delay(SampleInterval, token).ConfigureAwait(false);
        } while (!token.IsCancellationRequested);
        Volatile.Write(ref _gpuPercent, double.NaN);
    }

    internal static (string Uuid, double Percent)? SelectNvidia(string text, string? device)
    {
        (string, double)? found = null;
        using var reader = new StringReader(text);
        while (reader.ReadLine() is { } line)
        {
            int first = line.IndexOf(','), last = line.LastIndexOf(',');
            if (first < 0 || first == last) continue;
            string id = line[..first].Trim();
            if (!id.StartsWith("GPU-", StringComparison.Ordinal) || !Guid.TryParseExact(id.AsSpan(4), "D", out _)) continue;
            string name = line[(first + 1)..last].Trim().Trim('"');
            if (device is not null && !string.Equals(device, name, StringComparison.OrdinalIgnoreCase)) continue;
            if (found.HasValue) return null; // 同型号多卡无法仅凭名称消歧。
            found = (id, ParsePercent(line[(last + 1)..]));
        }
        return found;
    }

    internal static string? FindGpuCounter(string root, uint? vendor)
    {
        try
        {
            string? found = null;
            foreach (string card in Directory.EnumerateDirectories(root, "card*"))
            {
                if (!int.TryParse(Path.GetFileName(card).AsSpan(4), NumberStyles.None, CultureInfo.InvariantCulture, out _))
                    continue;
                string path = Path.Combine(card, "device", "gpu_busy_percent");
                if (!File.Exists(path)) continue;
                if (vendor is { } id)
                {
                    string expected = "0x" + id.ToString("x4", CultureInfo.InvariantCulture);
                    if (!string.Equals(File.ReadAllText(Path.Combine(card, "device", "vendor")).Trim(), expected,
                        StringComparison.OrdinalIgnoreCase)) continue;
                }
                if (found is not null) return null;
                found = path;
            }
            return found;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return null; }
    }

    private static double ParsePercent(string text) =>
        int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out int percent) && percent is >= 0 and <= 100
            ? percent : double.NaN;

    /// <inheritdoc/>
    public void Dispose() => DisposeAsync().AsTask().GetAwaiter().GetResult();

    /// <inheritdoc/>
    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync().ConfigureAwait(false);
        try { await _sampling.ConfigureAwait(false); }
        catch (OperationCanceledException) when (_stop.IsCancellationRequested) { }
        finally { _stop.Dispose(); }
    }
}
