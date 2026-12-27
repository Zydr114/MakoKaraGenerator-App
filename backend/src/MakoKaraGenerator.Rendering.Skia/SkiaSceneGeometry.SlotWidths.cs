using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    /// <summary>
    /// 按候选工程的实际槽位批量测量静态行宽，返回每行占父参考宽度的比例。
    /// 保留行内前奏、注音、宽度限制与单句缩放，忽略平移、旋转和播放时的效果。
    /// </summary>
    public IReadOnlyDictionary<string, double> MeasureSlotLineWidthRatios(ProjectSnapshot snapshot,
        string branchId, IReadOnlyList<LyricDisplayOccurrence> occurrences)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        ArgumentNullException.ThrowIfNull(occurrences);
        lock (_synchronizationRoot)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            var widths = new Dictionary<string, double>(occurrences.Count, StringComparer.Ordinal);
            if (occurrences.Count == 0) return widths;

            // 每个源行只装载一次。共用场景定义和实际父链，允许同一槽位的多句在同一批中测量。
            var frame = BindSlotLines(snapshot, branchId, occurrences);
            frame = PresetSceneStyleProjection.ApplyLines(snapshot, frame);
            foreach (var sample in frame.Lines)
            {
                var geometry = MeasureSceneGeometry(snapshot, frame, sample, snapshot.Composition).Geometry;
                widths.Add(sample.Frame.Line!.Id, geometry is null ? 0 :
                    (geometry.BottomRight.X - geometry.TopLeft.X) * geometry.Scale / sample.ParentReferenceWidth);
            }
            return widths;
        }
    }

    private static SceneFrame BindSlotLines(ProjectSnapshot snapshot, string branchId,
        IReadOnlyList<LyricDisplayOccurrence> occurrences)
    {
        var tree = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics);
        var branch = snapshot.Lyrics.Branches.First(item => item.Id == branchId);
        var program = tree.FindProgram(branchId)!;
        var transforms = tree.LineOverrides.Where(item => item.BranchId == branchId)
            .ToDictionary(item => item.LineId, item => item.LocalTransform, StringComparer.Ordinal);
        var layouts = new Dictionary<string, (LyricBranchPresentation Presentation, ImmutableArray<string> SlotIds)>(StringComparer.Ordinal);
        var lines = ImmutableArray.CreateBuilder<SceneLineSample>(occurrences.Count);
        foreach (var occurrence in occurrences)
        {
            var containerId = occurrence.Segment.ContainerId(program);
            if (!layouts.TryGetValue(containerId, out var layout))
            {
                layout = (tree.ResolveDisplay(branchId, containerId), tree.FindNode(containerId)!.Layout!.SlotIds);
                layouts.Add(containerId, layout);
            }
            if (layout.Presentation.SlotSequenceProfile is not { } profile ||
                (uint)occurrence.SlotIndex >= (uint)profile.Slots.Length)
                throw new ArgumentException("测量行必须绑定到实际槽位。", nameof(occurrences));
            var slot = profile.Slots[occurrence.SlotIndex];
            var line = occurrence.Line;
            var local = transforms.GetValueOrDefault(line.Id);
            SceneLineLeadIn? prefix = null;
            if (occurrence.LeadIn is { Enabled: true } cue &&
                cue.ResolveStyle(program) is { Placement.Position: LeadInPosition.InlinePrefix } style)
                prefix = new() { CueId = cue.Id, ProgramId = program.Id, BranchId = branchId, TargetLineId = line.Id, Style = style };
            lines.Add(new()
            {
                Branch = branch, Frame = new() { Line = line, LineIndex = occurrence.SourceIndex },
                Presentation = layout.Presentation, DisplayContainerId = containerId, DisplayClipId = occurrence.Segment.Clip?.Id,
                ParentNodeId = layout.SlotIds[occurrence.SlotIndex], SlotId = slot.Id,
                Placement = SceneDefinitionBuilder.SlotTextPlacement(slot.Placement),
                LocalTransform = local is null ? null : new() { Scale = local.Scale },
                CueId = prefix?.CueId, LeadIn = prefix,
            });
        }
        return SceneDefinitionBuilder.BindFrame(new()
        {
            Definition = SceneDefinitionBuilder.Build(snapshot), Lines = lines.MoveToImmutable(),
        }, snapshot.Composition);
    }
}
