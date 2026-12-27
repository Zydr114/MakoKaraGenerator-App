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
            var frame = V2AnchorFrame(active, timeUs, query, diagnostics, token);
            return FinalGeometryFor(active, frame);
        });
    }
}
