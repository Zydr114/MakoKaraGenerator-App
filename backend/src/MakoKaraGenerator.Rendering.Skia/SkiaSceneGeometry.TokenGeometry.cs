using System.Collections.Immutable;
using System.Globalization;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;
using Fx = MakoKaraGenerator.Scripting;
using V2 = MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    // 整行与逐字／字簇几何只由行对象、行基础样式（按行对象记忆，引用稳定）、装载身份与本帧行原点、基线、世界矩阵及前奏几何决定。
    // 行静止时各次锚点补算得到相同输入：按行对象记忆最近一次结果（每个管线各自一份，排版引擎不跨管线共享），
    // 命中即复用不可变测量结果，不再逐次重排字簇、重建绘制单元身份字符串。
    private readonly record struct LineMeasureKey(LyricStyle Style, string BranchId, string? BindingId, bool TokensMatchLineText,
        double OriginX, double BaselineY, SceneMatrix World, bool Participates, string? Cue, LeadInGeometry? Lead)
    {
        public bool Equals(LineMeasureKey other) => Style == other.Style && BranchId == other.BranchId && BindingId == other.BindingId
            && TokensMatchLineText == other.TokensMatchLineText && OriginX == other.OriginX && BaselineY == other.BaselineY
            && World == other.World && Participates == other.Participates && Cue == other.Cue
            && (ReferenceEquals(Lead, other.Lead) || Lead is not null && other.Lead is not null
                && Lead.GroupLeft == other.Lead.GroupLeft && Lead.GroupRight == other.Lead.GroupRight
                && Lead.GroupTop == other.Lead.GroupTop && Lead.GroupBottom == other.Lead.GroupBottom
                && Lead.UnitRects.AsSpan().SequenceEqual(other.Lead.UnitRects.AsSpan()));
        public override int GetHashCode() => HashCode.Combine(Style, BindingId, OriginX, BaselineY, World, Participates, Cue);
    }
    private sealed class LineMeasure<T>(LineMeasureKey key, T value)
    {
        internal LineMeasureKey Key { get; } = key;
        internal T Value { get; } = value;
    }
    private readonly ConditionalWeakTable<TextLineContent, LineMeasure<Fx.LineGeometrySample>> _lineMeasures = new();
    private readonly ConditionalWeakTable<TextLineContent, LineMeasure<ImmutableArray<Fx.TokenGeometrySample>>> _tokenMeasures = new();

    private static LineMeasureKey MeasureKey(LyricStyle style, SceneLineSample sample)
    {
        var geometry = sample.Geometry!;
        return new(style, sample.Branch.Id, sample.BindingId, sample.Frame.TokensMatchLineText, geometry.OriginX, geometry.BaselineY,
            geometry.WorldMatrix!.Value, sample.LeadIn?.Style.Effects.ParticipateInTextEffects == true, sample.LeadIn?.CueId, sample.LeadIn?.Geometry);
    }

    private static T Remember<T>(ConditionalWeakTable<TextLineContent, LineMeasure<T>> table, TextLineContent line, LineMeasureKey key, Func<T> measure)
    {
        if (table.TryGetValue(line, out var memo) && memo.Key == key) return memo.Value;
        var value = measure();
        table.AddOrUpdate(line, new(key, value));
        return value;
    }

    private ImmutableArray<Fx.LineGeometrySample> MeasureLineGeometries(ProjectSnapshot snapshot, SceneFrame frame)
    {
        return [.. frame.Lines.Select(sample =>
        {
            var line = sample.Content;
            var style = LineBaseStyle(snapshot.LyricStyle, sample);
            return Remember(_lineMeasures, line, MeasureKey(style, sample), () =>
            {
                ShapedLine shaped = GetLineLayout(sample, style).Shaped;
                var geometry = sample.Geometry!; SceneMatrix matrix = geometry.WorldMatrix!.Value;
                Fx.Affine2 world = new(matrix.A, matrix.B, matrix.C, matrix.D, matrix.Tx, matrix.Ty);
                var basis = MeasureUnits(shaped, [.. Enumerable.Range(0, shaped.DrawUnits.Length)], geometry.OriginX,
                    geometry.BaselineY, world, sample.BindingId!, "base", true);
                var progress = ProgressPath(shaped, 0, line.Text.Length, geometry, basis);
                if (sample.LeadIn is { Geometry: { } lead } hint)
                {
                    Fx.Rect2 bounds = new(lead.GroupLeft, lead.GroupTop, lead.GroupRight, lead.GroupBottom);
                    basis = basis with { AdvanceBounds = Union(basis.AdvanceBounds, [bounds])!.Value,
                        InkBounds = Union(basis.InkBounds, [bounds]), DrawUnits = hint.Style.Effects.ParticipateInTextEffects
                            ? [.. hint.Units.Select(u => LeadInDrawUnit(sample.BindingId!, hint.CueId, u.Index)), .. basis.DrawUnits] : basis.DrawUnits };
                }
                return new Fx.LineGeometrySample { BranchId = new(sample.Branch.Id), Target = new(new(line.Id), new(sample.BindingId!)),
                    BaseGeometry = basis, ProgressPath = progress };
            });
        })];
    }

    private static Fx.TextProgressPath ProgressPath(ShapedLine shaped, int start, int end,
        LineRenderGeometry line, Fx.GeometrySample basis)
    {
        var span = SweepAdvance(shaped, start, end);
        return new((float)line.OriginX + span.Start, (float)line.OriginX + span.End,
            (float)line.BaselineY, basis.AdvanceBounds.Center.Y);
    }

    private static Fx.TextProgressPath TokenProgressPath(ShapedLine shaped, int start, int end,
        LineRenderGeometry line, Fx.GeometrySample basis, AdvanceIndex? advances, ImmutableArray<int> indices)
    {
        TokenWipeSpan span = ResolveTokenWipeSpan(shaped, start, end, advances, indices);
        return new((float)line.OriginX + span.InkLeft, (float)line.OriginX + span.InkRight,
            (float)line.BaselineY, basis.AdvanceBounds.Center.Y);
    }

    private ImmutableArray<Fx.TokenGeometrySample> MeasureTokenGeometries(ProjectSnapshot snapshot, SceneFrame frame)
    {
        List<Fx.TokenGeometrySample> result = [];
        foreach (SceneLineSample sample in frame.Lines)
        {
            var line = sample.Content;
            if (line.Tokens.IsEmpty && sample.LeadIn is not { Style.Effects.ParticipateInTextEffects: true, Geometry: not null }) continue;
            var style = LineBaseStyle(snapshot.LyricStyle, sample);
            result.AddRange(Remember(_tokenMeasures, line, MeasureKey(style, sample), () => MeasureLineTokens(sample, line, style)));
        }
        return [.. result];
    }

    private ImmutableArray<Fx.TokenGeometrySample> MeasureLineTokens(SceneLineSample sample, TextLineContent line, LyricStyle style)
    {
        List<Fx.TokenGeometrySample> result = [];
        var layout = GetLineLayout(sample, style);
        ShapedLine shaped = layout.Shaped;
        var lineGeometry = sample.Geometry!;
        SceneMatrix matrix = lineGeometry.WorldMatrix!.Value;
        Fx.Affine2 world = new(matrix.A, matrix.B, matrix.C, matrix.D, matrix.Tx, matrix.Ty);
        if (sample.LeadIn is { Style.Effects.ParticipateInTextEffects: true, Geometry: { } lead } hint)
        {
            Fx.BindingId binding = new(sample.BindingId!);
            foreach (var unit in hint.Units)
            {
                var rect = lead.UnitRects[unit.Index];
                Fx.Rect2 bounds = new(rect.Left, rect.Top, rect.Right, rect.Bottom);
                Fx.TokenId id = new(unit.SyntheticTokenId);
                var draw = LeadInDrawUnit(binding.Value, hint.CueId, unit.Index);
                Fx.GeometrySample basis = new() { AdvanceBounds = bounds, InkBounds = bounds, Baseline = new(rect.Left, rect.Bottom),
                    BaseWorldMatrix = world, DrawUnits = [draw], CanTransformIndependently = true };
                result.Add(new() { BranchId = new(sample.Branch.Id), LineId = new(line.Id), WithRuby = new(id, binding),
                    BaseOnly = new(id, binding), BaseGeometry = basis, FamilyGeometry = basis,
                    Clusters = [new(new(id, binding, draw, 0), [id], 0, 1, basis)],
                    ProgressPath = new((float)rect.Left, (float)rect.Right, (float)rect.Bottom, (float)rect.CenterY) });
            }
        }
        var annotations = layout.Ruby;
        var owner = new WeakReference<SkiaSceneGeometry>(this);
        var baseOutlines = ShapeSource(owner, shaped, layout.OptionsAt, lineGeometry.OriginX, lineGeometry.BaselineY);
        var fonts = new ClusterFontSource(owner, layout, lineGeometry.OriginX, lineGeometry.BaselineY);
        Func<int, string, V2.GlyphOutlineResult> fontOutlines = fonts.Outline;
        Func<int, string, Fx.Rect2?> fontInk = fonts.Ink;
        int offset = 0;
        TextSpan[] spans = [.. line.Tokens.Select(token =>
        {
            var span = new TextSpan(offset, token.Text.Length); offset = span.End; return span;
        })];
        bool validMapping = sample.Frame.TokensMatchLineText && spans.All(static span => span.Length > 0);
        var partitions = validMapping ? layout.Run.Partition(spans) : [];
        var advances = validMapping ? new AdvanceIndex(shaped) : null;
        for (int i = 0; i < line.Tokens.Length; i++)
        {
            var token = line.Tokens[i];
            ImmutableArray<int> unitIndices = validMapping ? partitions[i].DrawUnitIndices : [];
            bool independent = validMapping && partitions[i].CanTransformIndependently;
            Fx.GeometrySample basis = MeasureUnits(shaped, unitIndices, lineGeometry.OriginX, lineGeometry.BaselineY,
                world, sample.BindingId!, "base", independent);
            List<Fx.RubyGeometrySample> ruby = [];
            foreach (RubyLayout annotation in annotations.Where(annotation => annotation.TokenIndex == i))
            {
                var measured = MeasureUnits(annotation.Shaped, [.. Enumerable.Range(0, annotation.Shaped.DrawUnits.Length)],
                    lineGeometry.OriginX + annotation.X, lineGeometry.BaselineY + annotation.Baseline,
                    world, sample.BindingId!, "ruby/" + annotation.Id, independent);
                ruby.Add(new(new(annotation.Id), measured) { SweepPaths = RubySweepPaths(annotation, lineGeometry) });
            }
            Fx.GeometrySample family = basis with
            {
                InkBounds = Union(basis.InkBounds, ruby.Select(static item => item.Geometry.InkBounds)),
                DrawUnits = [.. basis.DrawUnits, .. ruby.SelectMany(static item => item.Geometry.DrawUnits)],
            };
            Fx.TokenId tokenId = new(token.Id); Fx.BindingId bindingId = new(sample.BindingId!);
            List<V2.TextClusterGeometrySample> clusters = [];
            if (validMapping)
            {
                foreach (int unitIndex in unitIndices)
                {
                    var unit = shaped.DrawUnits[unitIndex];
                    // 相交的源区间必相邻，沿当前所属区间向两侧找完整的连字，无需逐字遍历整行。
                    int first = i, last = i;
                    while (first > 0 && spans[first - 1].End > unit.Utf16Start) first--;
                    while (last + 1 < spans.Length && spans[last + 1].Start < unit.Utf16End) last++;
                    ImmutableArray<Fx.TokenId> owners = first == last ? [tokenId]
                        : [.. Enumerable.Range(first, last - first + 1).Select(index => new Fx.TokenId(line.Tokens[index].Id))];
                    var measured = MeasureUnits(shaped, [unitIndex], lineGeometry.OriginX, lineGeometry.BaselineY,
                        world, sample.BindingId!, "base", owners.Length == 1 && shaped.MappingIsExact);
                    var target = new V2.TextClusterTarget(owners[0], bindingId, measured.DrawUnits[0], unitIndex);
                    clusters.Add(new(target, owners, unit.Utf16Start, unit.Utf16Length, measured)
                    {
                        ShapeSource = baseOutlines, Typography = ReadTypography(layout.OptionsAt(unitIndex), unit),
                        FontShapeSource = fontOutlines, FontInkSource = fontInk,
                    });
                }
                foreach (RubyLayout annotation in annotations.Where(annotation => annotation.TokenIndex == i))
                {
                    var rubyOutlines = ShapeSource(owner, annotation.Shaped, _ => annotation.Options,
                        lineGeometry.OriginX + annotation.X, lineGeometry.BaselineY + annotation.Baseline);
                    for (int unitIndex = 0; unitIndex < annotation.Shaped.DrawUnits.Length; unitIndex++)
                    {
                        var unit = annotation.Shaped.DrawUnits[unitIndex];
                        var measured = MeasureUnits(annotation.Shaped, [unitIndex], lineGeometry.OriginX + annotation.X,
                            lineGeometry.BaselineY + annotation.Baseline, world, sample.BindingId!, "ruby/" + annotation.Id,
                            annotation.Shaped.MappingIsExact);
                        var target = new V2.TextClusterTarget(tokenId, bindingId, measured.DrawUnits[0], unitIndex, new(annotation.Id));
                        clusters.Add(new(target, [tokenId], unit.Utf16Start, unit.Utf16Length, measured)
                        {
                            ShapeSource = rubyOutlines, Typography = ReadTypography(annotation.Options, unit),
                        });
                    }
                }
            }
            result.Add(new() { BranchId = new(sample.Branch.Id), LineId = new(line.Id), WithRuby = new(tokenId, bindingId),
                BaseOnly = new(tokenId, bindingId), BaseGeometry = basis, FamilyGeometry = family, Ruby = [.. ruby],
                Clusters = [.. clusters],
                SweepSegments = line.Lyric is { } lyric && token.Lyric is { } word ? LyricSampler.GetSweepSegments(lyric, word) : [],
                ProgressPath = validMapping ? TokenProgressPath(shaped, spans[i].Start, spans[i].End,
                    lineGeometry, basis, advances, unitIndices) : null });
        }
        return [.. result];
    }

    private static Fx.DrawUnitId LeadInDrawUnit(string binding, string cue, int unit)
        => new(FormattableString.Invariant($"{binding.Length}:{binding}/leadin/{Uri.EscapeDataString(cue)}/{unit}"));

    private static Fx.GeometrySample MeasureUnits(ShapedLine shaped, ImmutableArray<int> indices,
        double origin, double baseline, Fx.Affine2 world, string bindingId, string kind, bool independent)
    {
        ShapedDrawUnit[] units = [.. indices.Select(index => shaped.DrawUnits[index])];
        Fx.Rect2 advance = units.Length == 0 ? new(origin, baseline, origin, baseline)
            : new(origin + units.Min(static unit => unit.X), baseline + units.Min(static unit => unit.Ascent),
                origin + units.Max(static unit => unit.X + unit.Advance), baseline + units.Max(static unit => unit.Descent));
        IEnumerable<Fx.Rect2?> inks = units.SelectMany(static unit => unit.Glyphs).Select(glyph =>
            glyph.InkBounds is { } ink ? (Fx.Rect2?)new Fx.Rect2(origin + ink.Left, baseline + ink.Top,
                origin + ink.Right, baseline + ink.Bottom) : null);
        return new() { AdvanceBounds = advance, InkBounds = Union(null, inks), Baseline = new(advance.Left, baseline),
            BaseWorldMatrix = world, DrawUnits = [.. units.Select(unit => new Fx.DrawUnitId(
                bindingId.Length.ToString(CultureInfo.InvariantCulture) + ":" + bindingId + "/" + kind + "/"
                + unit.Utf16Start.ToString(CultureInfo.InvariantCulture) + ":" + unit.Utf16Length.ToString(CultureInfo.InvariantCulture)))],
            CanTransformIndependently = independent, DiagnosticCode = independent ? null : "UnsupportedGlyphPartition" };
    }

    private static Fx.Rect2? Union(Fx.Rect2? basis, IEnumerable<Fx.Rect2?> rectangles)
    {
        foreach (Fx.Rect2? rectangle in rectangles)
        {
            if (rectangle is not { } box) continue;
            basis = basis is { } current ? new(Math.Min(current.Left, box.Left), Math.Min(current.Top, box.Top),
                Math.Max(current.Right, box.Right), Math.Max(current.Bottom, box.Bottom)) : box;
        }
        return basis;
    }
}
