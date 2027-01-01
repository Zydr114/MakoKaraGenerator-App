using System.Diagnostics;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Worker;

// The private stdout pipe carries only protocol replies. Report completed milestones
// independently, including when the next operation never completes.
internal sealed class PreviewUpdateProgress(string requestId)
{
    private readonly string _tag = PerformanceTelemetry.CreateScriptIdentity(requestId);
    private readonly long _start = Stopwatch.GetTimestamp();

    internal void Mark(string stage)
    {
        long us = Stopwatch.GetElapsedTime(_start).Ticks / TimeSpan.TicksPerMicrosecond;
        Write(FormattableString.Invariant($"PREVIEW_UPDATE {_tag} {stage} {us}"));
    }

    // No trustworthy request identity exists until the complete message has been read.
    internal static void InvalidPacket() => Write("PREVIEW_UPDATE invalid");

    private static void Write(string line)
    {
        try { Console.Error.WriteLine(line); }
        catch (Exception error) when (error is IOException or ObjectDisposedException) { }
    }
}
