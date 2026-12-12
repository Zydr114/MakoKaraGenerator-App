using System.Diagnostics;

namespace MakoKaraGenerator.Rendering;

#pragma warning disable CS1591 // Fields of the fixed PREVIEW_RUNTIME diagnostic record.
/// <summary>Opt-in wall times for one serial preview factory invocation.</summary>
public sealed class PreviewTimings : IDisposable
{
    private static readonly AsyncLocal<PreviewTimings?> Scope = new();
    private readonly PreviewTimings? _parent = Scope.Value;
    private long _last = Stopwatch.GetTimestamp();
    public static PreviewTimings? Current => Scope.Value;
    public double Compile { get; set; }
    public double Resources { get; set; }
    public double Timeline { get; set; }
    public double Subscriptions { get; set; }
    public double Load { get; set; }
    public double Indexes { get; set; }
    public double Declare { get; set; }
    public double Particles { get; set; }
    public double Layout { get; set; }
    public double Evaluate { get; set; }
    public double Prepare { get; set; }
    public double Draw { get; set; }
    public static long Start(PreviewTimings? timing) => timing == null ? 0 : Stopwatch.GetTimestamp();
    public static double Elapsed(long start) => Stopwatch.GetElapsedTime(start).TotalMilliseconds;
    public PreviewTimings() => Scope.Value = this;
    public void Dispose() => Scope.Value = _parent;
    public double Lap()
    {
        long now = Stopwatch.GetTimestamp();
        double elapsed = Stopwatch.GetElapsedTime(_last, now).TotalMilliseconds;
        _last = now;
        return elapsed;
    }
}
