using System.Diagnostics;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>Monotonic preview timings. Desktop progress is independent of the opt-in benchmark summary.</summary>
public sealed class PreviewStageTrace
{
    private static long _sequence;
    private readonly long _id = Interlocked.Increment(ref _sequence);
    private readonly string _operation;
    private readonly TextWriter? _progress;
    private readonly long _start = Stopwatch.GetTimestamp();
    private readonly Dictionary<string, double> _ms = [];
    private long _last = Stopwatch.GetTimestamp();
    internal PreviewStageTrace(string operation, TextWriter? progress)
    {
        _operation = operation;
        _progress = progress;
        Mark("begin");
    }

    public static PreviewStageTrace? Start(string operation)
    {
        bool desktop = Environment.GetEnvironmentVariable("MAKO_PREVIEW_DIAGNOSTICS") == "1";
        if (!desktop && Environment.GetEnvironmentVariable("MAKO_PREVIEW_STAGES") != "1") return null;
        return new(operation, desktop ? Console.Error : null);
    }

    public void Mark(string stage, int? pid = null, string? code = null)
    {
        long now = Stopwatch.GetTimestamp();
        double ms = Stopwatch.GetElapsedTime(_last, now).TotalMilliseconds;
        if (stage is not ("begin" or "opened")) _ms[stage] = ms;
        _last = now;
        if (_progress is null) return;
        // Never forward exception text, project identifiers or Worker payloads.
        if (code is not null && (code.Length is 0 or > 80 || !code.All(c => char.IsAsciiLetterOrDigit(c) || c == '_')))
            code = "Unclassified";
        try
        {
            _progress.WriteLine("PREVIEW_DIAGNOSTIC " + JsonSerializer.Serialize(new
            {
                id = _id, operation = _operation, stage, pid, code, ms = Math.Round(ms, 2),
                totalMs = Math.Round(Stopwatch.GetElapsedTime(_start, now).TotalMilliseconds, 2)
            }));
        }
        catch (Exception error) when (error is IOException or ObjectDisposedException) { }
    }

    public void Report(GpuStreamWorkerOpened opened, string generation, string operation)
    {
        Mark("opened", opened.WorkerPid);
        if (Environment.GetEnvironmentVariable("MAKO_PREVIEW_STAGES") != "1") return;
        Console.Error.WriteLine("PREVIEW_STAGES " + JsonSerializer.Serialize(new
        {
            streamId = opened.StreamId, generation, operation, pid = opened.WorkerPid,
            epoch = opened.ProducerEpoch, ms = _ms
        }));
    }
}
