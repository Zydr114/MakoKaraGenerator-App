using System.Globalization;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

// Worker stderr is untrusted and independent of stdout. A late record can arrive
// after the next call starts. Keep only recent opaque tags and Host-issued ids.
internal sealed class PreviewUpdateObservations
{
    private static readonly string[] Stages = ["received", "decoded", "inputReady", "prepared", "committed", "replied", "cancelled", "rejected"];
    private sealed class Update(long id)
    {
        internal readonly long Id = id;
        internal int LastStage = -1;
        internal long TotalUs;
    }

    private readonly Dictionary<string, Update> _updates = new(StringComparer.Ordinal);
    private readonly Queue<string> _recent = [];

    internal void Register(string requestId, long id)
    {
        string tag = PerformanceTelemetry.CreateScriptIdentity(requestId);
        lock (_updates)
        {
            if (_recent.Count >= 8) _updates.Remove(_recent.Dequeue());
            _recent.Enqueue(tag);
            _updates[tag] = new(id);
        }
    }

    internal string? Sanitize(string line, int processId)
    {
        if (line == "PREVIEW_UPDATE invalid")
            return PreviewStageTrace.Format(0, "workerInput", "packetInvalid", processId, null, 0, 0);
        if (line.Length > 80 || line.Split(' ') is not ["PREVIEW_UPDATE", { Length: 16 } tag, var stage, var elapsed]
            || !long.TryParse(elapsed, NumberStyles.None, CultureInfo.InvariantCulture, out long totalUs)
            || totalUs is < 0 or > 120_000_000) return null;
        int index = Array.IndexOf(Stages, stage);
        if (index < 0) return null;
        lock (_updates)
        {
            if (!_updates.TryGetValue(tag, out var update) || index <= update.LastStage || totalUs < update.TotalUs) return null;
            long deltaUs = totalUs - update.TotalUs;
            update.LastStage = index;
            update.TotalUs = totalUs;
            if (stage is "replied" or "cancelled" or "rejected") _updates.Remove(tag);
            return PreviewStageTrace.Format(update.Id, "workerUpdate", Stages[index], processId, null, deltaUs / 1000d, totalUs / 1000d);
        }
    }
}
