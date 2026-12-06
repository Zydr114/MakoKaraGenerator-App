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

    internal ExportHardwareMonitor()
    {
        _sampling = Task.Run(() => Task.WhenAll(SampleCpuAsync(_stop.Token), SampleGpuAsync(_stop.Token)));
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

    private async Task SampleGpuAsync(CancellationToken token)
    {
        string[] paths = FindGpuCounters();
        double? utilization = ReadGpuCounters(paths);
        if (utilization is not null)
        {
            using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
            while (utilization is { } percent)
            {
                Volatile.Write(ref _gpuPercent, percent);
                if (!await timer.WaitForNextTickAsync(token).ConfigureAwait(false)) return;
                utilization = ReadGpuCounters(paths);
            }
            Volatile.Write(ref _gpuPercent, double.NaN);
        }

        string executable = OperatingSystem.IsWindows() ? "nvidia-smi.exe" : "nvidia-smi";
        string? path = Environment.GetEnvironmentVariable("PATH")?.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
            .Select(directory => Path.Combine(directory.Trim('"'), executable)).FirstOrDefault(File.Exists);
        if (path is null) return;

        using var nvidiaTimer = new PeriodicTimer(TimeSpan.FromMilliseconds(1500));
        do
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromSeconds(1));
            double? busiest = null;
            try
            {
                var result = await Cli.Wrap(path)
                    .WithArguments(["--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"])
                    .WithValidation(CommandResultValidation.None)
                    .ExecuteBufferedAsync(timeout.Token).ConfigureAwait(false);
                if (result.ExitCode == 0)
                {
                    using var reader = new StringReader(result.StandardOutput);
                    while (reader.ReadLine() is { } line)
                        busiest = HighestPercent(busiest, line);
                }
            }
            catch (OperationCanceledException) when (!token.IsCancellationRequested) { }
            catch (Exception error) when (error is Win32Exception or IOException or UnauthorizedAccessException)
            {
                Volatile.Write(ref _gpuPercent, double.NaN);
                return;
            }
            Volatile.Write(ref _gpuPercent, busiest ?? double.NaN);
        } while (await nvidiaTimer.WaitForNextTickAsync(token).ConfigureAwait(false));
    }

    private static string[] FindGpuCounters()
    {
        if (!OperatingSystem.IsLinux()) return [];
        try
        {
            return Directory.EnumerateDirectories("/sys/class/drm", "card*")
                .Where(card => int.TryParse(Path.GetFileName(card).AsSpan(4), NumberStyles.None, CultureInfo.InvariantCulture, out _))
                .Select(card => Path.Combine(card, "device", "gpu_busy_percent")).Where(File.Exists).ToArray();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return []; }
    }

    private static double? ReadGpuCounters(string[] paths)
    {
        double? busiest = null;
        foreach (string path in paths)
        {
            try { busiest = HighestPercent(busiest, File.ReadAllText(path)); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
        return busiest;
    }

    private static double? HighestPercent(double? current, string text) =>
        int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out int percent) && percent is >= 0 and <= 100
            ? Math.Max(current ?? 0, percent) : current;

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
