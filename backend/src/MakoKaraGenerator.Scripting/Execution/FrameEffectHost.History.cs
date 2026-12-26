using System.Collections.Immutable;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed partial class FrameEffectHost
{
    private GeometryHistory HistoryFor(ActiveEffect active, FinalSceneGeometry current, V2AnchorRequest query,
        RuntimeDiagnosticBuffer diagnostics, CancellationToken token)
    {
        int cut = CutTimesUs.BinarySearch(current.TimeUs);
        if (cut < 0) cut = ~cut - 1;
        long start = cut < 0 ? 0 : CutTimesUs[cut];
        return new(active.Pure!.Source, current, start, timeUs =>
        {
            using var measured = query.Budget.Measure();
            query.Budget.Check();
            if (!query.TextFrames.TryGetValue(timeUs, out var frame))
            {
                query.Budget.Time(timeUs);
                frame = Evaluate(timeUs, query.Request.OutputMode, query.Request.Target, diagnostics, token, anchorBudget: query.Budget);
                long bytes = 1024L + frame.FinalGeometry.Sum(static t => 768L + t.Clusters.Length * 192L)
                    + 512L * (frame.FinalLineGeometry.Length + frame.FinalMarkGeometry.Length + frame.FinalGroupGeometry.Length);
                query.Particles.ReserveBytes(active.Pure.ParticleOwner!, bytes, query.Request.TimeUs);
                query.TextFrames.Add(timeUs, frame);
            }
            return FinalGeometryFor(active, frame);
        });
    }
}
