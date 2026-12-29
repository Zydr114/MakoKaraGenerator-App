using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    /// <inheritdoc/>
    public LineRenderGeometry? GetLineGeometry(ProjectSnapshot snapshot, string lineId)
    {
        return GetSceneFrame(snapshot, 0, lineId).Lines.FirstOrDefault(entry => entry.Frame.Line?.Id == lineId)?.Geometry;
    }

    /// <inheritdoc/>
    public SceneFrame GetSceneFrame(ProjectSnapshot snapshot, long timeUs, string? editingLineId = null)
    {
        return MeasureSceneFrame(snapshot, timeUs, editingLineId, false);
    }

    /// <summary>同一几何后端的测量采样接缝；效果会话可使用布局代表或固定编辑行。</summary>
    public SceneFrame GetMeasurementSceneFrame(ProjectSnapshot snapshot, long timeUs, bool layoutReference,
        string? editingLineId = null, string? editingCueId = null)
        => MeasureSceneFrame(layoutReference ? LayoutReferenceScene.CreateSnapshot(snapshot) : snapshot,
            timeUs, editingLineId, layoutReference, editingCueId);

    internal SceneFrame MeasureSceneFrame(ProjectSnapshot snapshot, long timeUs, string? editingLineId, bool layoutReference, string? editingCueId = null)
    {
        lock (_synchronizationRoot)
            return MeasureSceneFrameCore(snapshot, timeUs, editingLineId, layoutReference, editingCueId);
    }

    private SceneFrame MeasureSceneFrameCore(ProjectSnapshot snapshot, long timeUs, string? editingLineId, bool layoutReference, string? editingCueId)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        ObjectDisposedException.ThrowIf(_disposed, this);
        // 先固定实际字体提供的原子区间，普通渲染、编辑测量与效果会话共享文字边界。
        snapshot = TextPresentationCatalog.Measure(snapshot, this, default);
        SceneFrame frame = layoutReference ? LayoutReferenceScene.Sample(snapshot)
            : editingLineId is null ? LyricSceneSampler.SampleFrame(snapshot, timeUs) : SampleEditingFrame(snapshot, timeUs, editingLineId, editingCueId);
        frame = PresetSceneStyleProjection.ApplyLines(snapshot, frame);
        var arranged = ArrangeStaticRows(snapshot, frame, snapshot.Composition);
        frame = MeasureFrameElements(snapshot, frame with { Lines = [.. arranged.Select(sample => MeasureSceneGeometry(snapshot, frame, sample, snapshot.Composition, includeWorld: true))] });
        frame = frame with { TokenGeometries = MeasureTokenGeometries(snapshot, frame), LineGeometries = MeasureLineGeometries(snapshot, frame),
            MarkGeometries = [], TextMarks = [] };
        return frame with { GroupGeometries = MeasureGroupInk(frame) };
    }

    private static SceneFrame SampleEditingFrame(ProjectSnapshot snapshot, long timeUs, string lineId, string? editingCueId = null)
    {
        var definition = SceneDefinitionBuilder.Build(snapshot);
        var captions = TextPresentationCatalog.For(snapshot);
        // 固定编辑行只替换歌词采样，独立字幕仍按同一请求时间筛选，保留自身的绑定身份。
        SceneFrame Bind(IEnumerable<SceneLineSample> lyrics) => SceneDefinitionBuilder.BindFrame(new()
        {
            Definition = definition,
            TimeUs = timeUs,
            Lines = [.. lyrics.Select(line => line with { BindingId = "layout/" + line.ElementId }),
                .. captions.Rows.Where(row => row.Block.Range.IsVisible(timeUs)).Select(row => row.Sample(timeUs))],
        }, snapshot.Composition);
        snapshot = snapshot with { LyricPresentation = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics) };
        var branch = snapshot.Lyrics.Branches.FirstOrDefault(item => item.Lines.Any(line => line.Id == lineId));
        if (branch is null) return Bind([]);
        var tree = snapshot.LyricPresentation;
        var program = tree.FindProgram(branch.Id)!;
        var selected = branch.Lines.First(line => line.Id == lineId);
        var segment = LyricDisplaySegmentResolver.Resolve(branch, program, selected.Time?.StartUs ?? 0);
        var assignedClip = program.Clips.FirstOrDefault(item => item.LineIds.Contains(lineId));
        string containerId = assignedClip?.ContainerId ?? program.DefaultContainerId;
        var presentation = tree.ResolveDisplay(branch.Id, containerId);
        List<SceneLineSample> lines = [];
        if (presentation.SlotSequenceProfile is { } profile)
        {
            var members = LyricDisplaySegmentResolver.ScheduleMembers(branch, assignedClip is null ? segment : segment with
                { Clip = assignedClip, Lines = LyricDisplaySegmentResolver.Members(branch, assignedClip) });
            // 段落边界使用完整调度上下文。先分段再忽略未打轴行，避免在时间未知处误判停唱。
            int selectedIndex = members.IndexOf(selected);
            if (selectedIndex >= 0 && program.Paragraphs is { } settings)
            {
                var (first, end) = LyricParagraphResolver.Range(members, selectedIndex, settings);
                members = members.Slice(first, end - first);
            }
            var timed = members.Where(line => line.Time is { IsValid: true }).ToArray();
            int index = Array.FindIndex(timed, line => line.Id == lineId);
            int count = profile.Slots.Length;
            int start = index < 0 ? 0 : index / count * count;
            void Add(LyricLine line, int slotIndex)
            {
                lines.Add(new() { Branch = branch, Presentation = presentation, Frame = StaticSample(line), LocalTransform = tree.FindLine(line.Id)?.LocalTransform,
                    DisplayClipId = assignedClip?.Id,
                    DisplayContainerId = containerId, SlotId = profile.Slots[slotIndex].Id,
                    ParentNodeId = tree.FindNode(containerId)!.Layout!.SlotIds[slotIndex],
                    Placement = SceneDefinitionBuilder.SlotTextPlacement(profile.Slots[slotIndex].Placement) });
            }
            if (index < 0)
            {
                Add(selected, 0);
                for (int i = 0; i < Math.Min(count - 1, timed.Length); i++) Add(timed[i], i + 1);
            }
            else
            {
                for (int i = start; i < Math.Min(start + count, timed.Length); i++)
                    if (assignedClip is null || assignedClip.LineIds.Contains(timed[i].Id)) Add(timed[i], i % count);

                // 末轮不足一屏时只补入本段末句退场前实际留在空槽的行，跳过或提前被替换的行不会复活。
                int lastCount = timed.Length - start;
                if (start > 0 && lastCount < count && profile.RetentionPolicy == SlotRetentionPolicy.UntilSlotReplacement)
                {
                    var schedule = LyricDisplayScheduleBuilder.Build(branch, program, tree);
                    var last = schedule.FirstOrDefault(row => row.Line.Id == timed[^1].Id);
                    if (last is not null && last.Segment.Clip == assignedClip)
                        foreach (var row in schedule)
                            if (row.Segment == last.Segment && row.SlotIndex >= lastCount && row.Contains(last.HideTimeUs - 1))
                                Add(row.Line, row.SlotIndex);
                }
            }
        }
        else
        {
            IEnumerable<LyricLine> members = [selected];
            if (branch.Role == LyricBranchRole.Custom && branch.TimingMode == LyricBranchTimingMode.Independent
                && presentation.PolicyFor(branch) == LyricBranchAnimationPolicy.Static && selected.Time is { IsValid: true } selectedTime)
                members = segment.Lines.Where(line => line.Time is { IsValid: true } range
                    && range.StartUs < selectedTime.EndUs && selectedTime.StartUs < range.EndUs);
            foreach (var line in members)
                lines.Add(new() { Branch = branch, Presentation = presentation, Frame = StaticSample(line),
                    LocalTransform = tree.FindLine(line.Id)?.LocalTransform, DisplayClipId = assignedClip?.Id,
                    DisplayContainerId = containerId, Placement = presentation.DefaultPlacement });
        }
        var bound = Bind(lines);
        var cue = program.LeadIns.FirstOrDefault(item => item.Enabled && item.TargetLineId == lineId && (editingCueId is null || item.Id == editingCueId));
        if (cue is null || LeadInTiming.ActiveRange(selected, cue.DurationUs, cue.ResolveStyle(program).Animation) is not { } range) return bound;
        var leadIn = LeadInAnimationEvaluator.Evaluate(program, cue, selected, range, range.StartUs);
        var updatedLines = bound.Lines.Select(line => line.Frame.Line?.Id == lineId ? line with { CueId = cue.Id, LeadIn = leadIn } : line).ToImmutableArray();
        bound = bound with { Lines = updatedLines };
        var target = bound.Lines.Single(line => line.Content.Id == lineId);
        return bound with { LeadIns = [new() { CueId = cue.Id, ProgramId = program.Id,
            ContainerId = target.DisplayContainerId ?? target.ContainerId, TargetElementId = target.ElementId, TargetBindingId = target.BindingId!,
            BranchId = branch.Id, TargetLineId = lineId, Range = range, ElapsedMarks = leadIn.Units.Count(unit => unit.IsElapsed),
            NormalizedProgress = leadIn.NormalizedProgress, BlinkOpacity = leadIn.GroupBlinkOpacity }] };
    }

    /// <inheritdoc/>
    public LineRenderGeometry? GetNodeGeometry(ProjectSnapshot snapshot,string nodeId,string? editingLineId = null)
        => SceneEditorGeometry.ForNode(snapshot,GetSceneFrame(snapshot,0,editingLineId),nodeId);
    /// <inheritdoc/>
    public LineRenderGeometry? GetLocalTransformGeometry(ProjectSnapshot snapshot,string lineId)
        => SceneEditorGeometry.ForLine(snapshot,GetSceneFrame(snapshot,0,lineId),lineId);

    internal static TextLayoutOptions LayoutOptionsFor(LyricStyle style) => new()
    {
        FamilyName = style.FontFamilyName, FontSizePx = style.FontSizePx,
        FallbackFamilyNames = style.Typography.FallbackFamilyNames,
        FontWeight = style.FontWeight, IsBold = style.IsBold, IsItalic = style.IsItalic,
        LetterSpacingPx = style.LetterSpacingPx,
    };

    private static LineRenderGeometry BuildGeometry(string lineId, LyricStyle style,
        ShapedLine shaped, Composition composition, ScenePlacement? defaultPlacement = null,
        TextInkBounds? groupInk = null, double maxWidthRatio = 1,
        SceneLineSample? scene = null, bool includeWorld = true)
    {
        double width = scene?.ParentReferenceWidth > 0 ? scene.ParentReferenceWidth : composition.CanvasWidth,
            height = scene?.ParentReferenceHeight > 0 ? scene.ParentReferenceHeight : composition.CanvasHeight;
        TextInkBounds baseInk = shaped.InkBounds ?? new(0, -style.FontSizePx * .85f, shaped.Width, style.FontSizePx * .15f);
        TextInkBounds ink = groupInk ?? baseInk;
        double cx = (ink.Left + ink.Right) / 2d, cy = (ink.Top + ink.Bottom) / 2d;
        ScenePlacement basis = defaultPlacement ?? LinePlacementEditor.ResolveDefault(style);
        var local = scene?.LocalTransform ?? LyricLocalTransform.Neutral;
        ScenePlacement placement = basis with { Position = new(basis.Position.X + local.OffsetXRatio, basis.Position.Y + local.OffsetYRatio),
            RotationDegrees = basis.RotationDegrees + local.RotationDegrees, Scale = basis.Scale * local.Scale };
        double pivotX = placement.Position.X * width, pivotY = placement.Position.Y * height;
        (double ax, double ay) = placement.Anchor switch
        {
            ScenePlacementAnchor.TopLeft => (ink.Left, ink.Top),
            ScenePlacementAnchor.TopCenter => (cx, ink.Top),
            ScenePlacementAnchor.BottomRight => (ink.Right, ink.Bottom),
            ScenePlacementAnchor.LeftCenter => (ink.Left, cy),
            ScenePlacementAnchor.RightCenter => (ink.Right, cy),
            _ => (cx, cy),
        };
        double origin = pivotX - ax, baseline = pivotY - ay;
        double scale = style.Scale * basis.Scale, rotation = placement.RotationDegrees;
        if (ink.Right > ink.Left) scale = Math.Min(scale, width * maxWidthRatio / (ink.Right - ink.Left));
        scale *= local.Scale;
        var localMatrix = SceneMatrix.Translate(pivotX, pivotY)
            * SceneMatrix.RotateScale(rotation, placement.Scale)
            * SceneMatrix.RotateScale(0, scale / placement.Scale)
            * SceneMatrix.Translate(-pivotX, -pivotY);
        var parent = includeWorld && scene is not null ? scene.ParentMatrix : SceneMatrix.Identity;
        return new LineRenderGeometry
        {
            LineId = lineId, Placement = placement, OriginX = origin, BaselineY = baseline,
            ElementId = scene?.ElementId, ContainerId = scene?.ContainerId, BindingId = scene?.BindingId,
            WorldMatrix = parent * localMatrix,
            Pivot = parent.Map(new(pivotX, pivotY)), Scale = scale, RotationDegrees = rotation,
            TopLeft = new(origin + ink.Left, baseline + ink.Top),
            BottomRight = new(origin + ink.Right, baseline + ink.Bottom),
            BaseTopLeft = new(origin + baseInk.Left, baseline + baseInk.Top),
            BaseBottomRight = new(origin + baseInk.Right, baseline + baseInk.Bottom),
        };
    }

    private static LyricFrameSample StaticSample(LyricLine line)
    {
        int offset = 0;
        var tokens = line.Tokens.Select((token, index) =>
        {
            TokenSample sample = new(index, offset, token.Text.Length, 0, ProgressSource.Unavailable, false);
            offset += token.Text.Length;
            return sample;
        }).ToImmutableArray();
        return new LyricFrameSample { Line = line, Tokens = tokens,
            TokensMatchLineText = string.Concat(line.Tokens.Select(entry => entry.Text)) == line.Text };
    }
}
