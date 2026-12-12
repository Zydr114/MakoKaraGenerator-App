using System.Diagnostics;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>Opt-in monotonic timings for one preview generation, before publication.</summary>
public sealed class PreviewStageTrace
{
    private readonly Dictionary<string, double> _ms = [];
    private long _last = Stopwatch.GetTimestamp();
    private PreviewStageTrace() { }

    public static PreviewStageTrace? Start() => Environment.GetEnvironmentVariable("MAKO_PREVIEW_STAGES") == "1" ? new() : null;

    public void Mark(string stage)
    {
        long now = Stopwatch.GetTimestamp();
        _ms[stage] = Stopwatch.GetElapsedTime(_last, now).TotalMilliseconds;
        _last = now;
    }

    public void Report(GpuStreamWorkerOpened opened, string generation, string operation)
    {
        Console.Error.WriteLine("PREVIEW_STAGES " + JsonSerializer.Serialize(new
        {
            streamId = opened.StreamId, generation, operation, pid = opened.WorkerPid,
            epoch = opened.ProducerEpoch, ms = _ms
        }));
    }
}
