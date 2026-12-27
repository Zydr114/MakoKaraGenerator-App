using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Application;

/// <summary>按候选工程的有效样式批量测量行宽与父参考宽度的比值。测量不可用时返回 null。</summary>
public delegate Task<IReadOnlyDictionary<string, double>?> MeasureSlotLineWidths(
    Project candidate, string branchId, IReadOnlyList<string> lineIds, CancellationToken cancellationToken);

public static partial class BasicLayoutOperation
{
    /// <summary>先确定布局与片段，再按实际槽位一次性写入双行偏移。省略开关时保留所有原微调。</summary>
    public static async Task<(BasicLayoutPreview Preview, BasicLayoutError? Error)> PreviewAsync(
        Project source, string branchId, BasicLayoutPreset preset, IReadOnlyList<string>? selectedLineIds,
        BasicLayoutNames names, bool? smartAlignment, MeasureSlotLineWidths? measureWidths,
        CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (smartAlignment.HasValue && preset != BasicLayoutPreset.KaraokeDouble)
            return Reject(new(BasicLayoutErrorCode.InvalidPreset) { Detail = "智能布局开关仅适用于卡拉 OK 双行。" });
        if (!TryPreview(source, branchId, preset, selectedLineIds, names, out var preview, out var error)
            || smartAlignment is null)
            return (preview, error);

        var candidate = preview.Result;
        var tree = candidate.LyricPresentation;
        var branch = candidate.Lyrics.Branches.First(item => item.Id == branchId);
        Dictionary<string, double> offsets = new(StringComparer.Ordinal);
        if (smartAlignment.Value)
        {
            var selected = selectedLineIds?.ToHashSet(StringComparer.Ordinal);
            LyricDisplayOccurrence[] rows;
            try
            {
                var schedule = LyricDisplayScheduleBuilder.Build(branch, tree.FindProgram(branchId)!, tree);
                rows = [.. schedule.Where(row => selected is null || selected.Contains(row.Line.Id))];
            }
            catch (InvalidOperationException conflict)
            {
                return Reject(new(BasicLayoutErrorCode.ScheduleFailure) { Detail = conflict.Message });
            }
            // 没有显示时刻就没有实际槽位。保留这些行原有的 X，待打轴后重新套用。
            if (rows.Length == 0) return (preview, null);
            if (measureWidths is null) return Reject(new(BasicLayoutErrorCode.MeasurementFailed));
            var widths = await measureWidths(candidate, branchId, rows.Select(row => row.Line.Id).ToArray(),
                cancellationToken).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            if (widths is null || widths.Count != rows.Length) return Reject(new(BasicLayoutErrorCode.MeasurementFailed));
            foreach (var row in rows)
            {
                if (row.SlotIndex is not (0 or 1) || !widths.TryGetValue(row.Line.Id, out double width)
                    || !double.IsFinite(width) || width < 0)
                    return Reject(new(BasicLayoutErrorCode.MeasurementFailed));
                // 两端锚点 5% / 95%，短句中心 35% / 65%。达到 60% 行宽时自然贴回锚点。
                double shift = Math.Max(0, .30 - width / 2);
                offsets.Add(row.Line.Id, row.SlotIndex == 0 || shift == 0 ? shift : -shift);
            }
        }
        else
        {
            foreach (string id in selectedLineIds ?? branch.Lines.Select(line => line.Id))
                offsets.Add(id, 0);
        }

        // 就地替换原记录的 X，保持其余属性与顺序。新记录按来源顺序追加。
        var lines = tree.LineOverrides.ToBuilder();
        for (int i = 0; i < lines.Count; i++)
        {
            var line = lines[i];
            if (line.BranchId != branchId || !offsets.Remove(line.LineId, out double x)) continue;
            var local = line.LocalTransform ?? LyricLocalTransform.Neutral;
            if (local.OffsetXRatio != x) lines[i] = line with { LocalTransform = local with { OffsetXRatio = x } };
        }
        foreach (var (id, x) in offsets)
            if (x != 0) lines.Add(new() { BranchId = branchId, LineId = id, LocalTransform = new() { OffsetXRatio = x } });

        if (!PresentationEditor.TrySetTree(candidate, tree with { LineOverrides = lines.ToImmutable() }, out var result, out var report))
            return Reject(new(BasicLayoutErrorCode.PresentationInvalid) { Validation = report });
        return (preview with { Result = result }, null);

        (BasicLayoutPreview, BasicLayoutError) Reject(BasicLayoutError reason) =>
            (new(source, source, 0, 0, source.LyricPresentation.Nodes.Length, 0, []), reason);
    }
}
