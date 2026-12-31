using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;
using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;
using static MakoKaraGenerator.Rendering.Skia.SkiaGradientFactory;
using static MakoKaraGenerator.Rendering.Skia.SkiaWipeRenderer;
using static MakoKaraGenerator.Rendering.Skia.SkiaTextWarpRenderer;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private void ValidateNativePreparedFrame(PreparedRenderFrame? prepared)
    {
        if (prepared is null) return;
        _overlays.ValidateNativeOverlays(prepared);
        foreach (var transform in prepared.TokenTransforms) Matrix(transform.LocalMatrix);
        foreach (var transform in prepared.BaseTransforms) Matrix(transform.LocalMatrix);
        foreach (var transform in prepared.ClusterTransforms) Matrix(transform.LocalMatrix);
        foreach (var transform in prepared.MarkTransforms) Matrix(transform.LocalMatrix);
        foreach (var transform in prepared.LineTransforms) Matrix(transform.LocalMatrix);
        foreach (var transform in prepared.GroupTransforms) Matrix(transform.LocalMatrix);
        foreach (var geometry in prepared.FinalGroupGeometry)
        {
            Matrix(geometry.BaseWorldMatrix);
            var box = geometry.ReferenceBounds;
            var corners = new Fx.Point2[] { new(box.Left, box.Top), new(box.Right, box.Top), new(box.Right, box.Bottom), new(box.Left, box.Bottom) };
            foreach (var point in corners.Select(geometry.BaseWorldMatrix.Map).Concat(geometry.WorldInkCorners))
                if (!float.IsFinite((float)point.X) || !float.IsFinite((float)point.Y))
                    throw new PreparedFrameException("UnsupportedNativeCoordinates", "组效果几何超出后端有限范围。");
        }
        foreach (var line in prepared.FinalLineGeometry)
        {
            Matrix(line.BaseGeometry.BaseWorldMatrix);
            foreach (var point in line.BaseGeometry.WorldInkCorners)
                if (!float.IsFinite((float)point.X) || !float.IsFinite((float)point.Y))
                    throw new PreparedFrameException("UnsupportedNativeCoordinates", "整行效果几何超出后端有限范围。");
        }
        foreach (var geometry in prepared.FinalMarkGeometry)
        {
            Matrix(geometry.Geometry.BaseWorldMatrix);
            foreach (var point in geometry.Geometry.WorldInkCorners)
                if (!float.IsFinite((float)point.X) || !float.IsFinite((float)point.Y))
                    throw new PreparedFrameException("UnsupportedNativeCoordinates", "标记效果几何超出后端有限范围。");
        }
        foreach (var geometry in prepared.FinalGeometry)
        {
            Matrix(geometry.BaseGeometry.BaseWorldMatrix);
            foreach (var point in geometry.FamilyGeometry.WorldInkCorners)
                if (!float.IsFinite((float)point.X) || !float.IsFinite((float)point.Y))
                    throw new PreparedFrameException("UnsupportedNativeCoordinates", "效果几何超出后端有限坐标范围。");
        }
        foreach (var output in prepared.TokenStyles)
        {
            var style = prepared.GetTokenDrawingStyle(output.Target);
            var line = prepared.Scene.Lines.Single(item => item.BindingId == output.Target.BindingId.Value);
            var layout = _geometry.GetLineLayout(line, style);
            var shaped = layout.Shaped;
            ValidateGradients(style, shaped);
            foreach (var ruby in layout.Ruby) ValidateGradients(style, ruby.Shaped, new LineSpan(0f, shaped.Width));
        }
        foreach (var output in prepared.MarkStyles)
        {
            var style = prepared.GetMarkDrawingStyle(output.Target);
            var mark = prepared.Scene.TextMarks.Single(item => item.NodeId == output.Target.NodeId.Value && item.CueId == output.Target.CueId.Value
                && item.Geometry.BindingId == output.Target.BindingId.Value);
            ValidateGradients(style, _geometry.GetLayout(mark.Text, LayoutOptionsFor(style)));
        }
        foreach (var output in prepared.BaseStyles)
        {
            var style = prepared.GetBaseDrawingStyle(output.Target);
            var line = prepared.Scene.Lines.Single(item => item.BindingId == output.Target.BindingId.Value);
            ValidateGradients(style, _geometry.GetLineLayout(line, style).Shaped);
        }
        foreach (var entry in prepared.ClusterStyles.Values)
        {
            var line = prepared.Scene.Lines.Single(item => item.BindingId == entry.Target.BindingId.Value);
            var layout = _geometry.GetLineLayout(line, entry.Drawing);
            if (entry.Target.RubyId is { } id)
                ValidateGradients(entry.Drawing, layout.Ruby.First(item => item.Id == id.Value).Shaped, new LineSpan(0f, layout.Shaped.Width));
            else ValidateGradients(entry.Drawing, layout.Shaped);
        }
        void ValidateGradients(LyricStyle style, ShapedLine shaped, LineSpan? span = null)
        {
            // 两态各层描边的渐变都要校验（多重描边每层可用渐变，P3 设计 §6.2）。
            var strokeGradients = style.Unsung.Strokes.Concat(style.ForState(true).Unsung.Strokes).Select(static layer => layer.Gradient);
            foreach (var gradient in strokeGradients.Prepend(style.SungFill.Gradient).Prepend(style.UnsungFill.Gradient))
            {
                if (gradient is not null && GradientSupport.IsSupported(gradient))
                    ValidateNativeGradient(gradient, shaped, style, prepared.Snapshot.Composition, span);
            }
        }
        static void Matrix(Fx.Affine2 matrix)
        {
            if (!float.IsFinite((float)matrix.A) || !float.IsFinite((float)matrix.B) || !float.IsFinite((float)matrix.C)
                || !float.IsFinite((float)matrix.D) || !float.IsFinite((float)matrix.Tx) || !float.IsFinite((float)matrix.Ty))
                throw new PreparedFrameException("UnsupportedNativeCoordinates", "效果矩阵超出后端有限坐标范围。");
            var native = new SKMatrix((float)matrix.A, (float)matrix.C, (float)matrix.Tx,
                (float)matrix.B, (float)matrix.D, (float)matrix.Ty, 0, 0, 1);
            if (!native.TryInvert(out var inverse) || !float.IsFinite(inverse.ScaleX) || !float.IsFinite(inverse.ScaleY)
                || !float.IsFinite(inverse.SkewX) || !float.IsFinite(inverse.SkewY)
                || !float.IsFinite(inverse.TransX) || !float.IsFinite(inverse.TransY))
                throw new PreparedFrameException("UnsupportedNativeCoordinates", "效果矩阵转换到后端精度后不可逆，不能静默丢失文字。");
        }
    }
    private sealed record LinePartitions(TextLineContent Line, ShapedLine Shaped, ImmutableArray<DrawUnitPartition> Partitions);
    private LinePartitions? _lastPartitions;

    private ImmutableArray<DrawUnitPartition> GetDrawPartitions(TextLineContent line, ShapedLine shaped)
    {
        if (_lastPartitions is { } cached && ReferenceEquals(cached.Line, line) && ReferenceEquals(cached.Shaped, shaped))
            return cached.Partitions;
        var spans = new TextSpan[line.Tokens.Length];
        int offset = 0;
        for (int i = 0; i < spans.Length; i++)
        {
            spans[i] = new(offset, line.Tokens[i].Text.Length);
            offset = spans[i].End;
        }
        var partitions = GlyphPartitioner.Partition(shaped, spans);
        _lastPartitions = new(line, shaped, partitions);
        return partitions;
    }

    private void ExecuteLinePlan(SKCanvas canvas, RenderRequest request, PreparedRenderFrame? prepared, SceneLineSample scene,
        LineLayout layout, IReadOnlyList<RubyLayout> ruby,
        LyricStyle lineStyle, Composition composition, float origin, float baseline, bool antialias,
        Dictionary<string, Fx.TokenFamilyTransform>? byToken, Dictionary<string, Fx.TokenFamilyStyle>? byStyle, CapturePaint? capture = null,
        Dictionary<string, Fx.TokenGeometrySample>? warpedFamilies = null, ImageSurfaceBudgetFrame? resources = null)
    {
        var sample = scene.Frame;
        var line = scene.Content;
        var basis = layout.Shaped;
        if (prepared is { ClusterFonts.IsEmpty: false } or { GlyphFaces.IsEmpty: false })
            layout = DrawingLayout(prepared, scene.BindingId!, layout);
        var shaped = layout.Shaped;
        var options = layout.Run.Options;
        var inline = layout.InlineRuns;
        var span = inline is null ? SharedGradientSpan(scene) : InlineGradientSpan(inline);
        bool raw = capture?.RawGeometry == true;
        double lineOpacity = raw ? 1 : prepared?.GetLineOpacity(new(new(line.Id), new(scene.BindingId!))) ?? 1;
        if (lineOpacity == 0) return;
        DrawLeadIn(canvas, request, scene, capture, lineOpacity, byToken, byStyle, warpedFamilies, resources);

        bool HasLocalPaint(TextUnitContent unit) => TokenStyleSupport.HasDrawableOverride(unit.StyleOverride)
            || HasGlow(lineStyle) && (LocalGlowSource(unit.Resolution, line.Resolution, false) is not null
                || LocalGlowSource(unit.Resolution, line.Resolution, true) is not null);

        bool partitioned = capture?.TokenId is not null || capture?.ExcludedTokens is { Count: > 0 }
            || byToken is not null || byStyle is not null || warpedFamilies is not null || HasTextPartitions(prepared, scene.BindingId!)
            || inline is null && sample.TokensMatchLineText && line.Tokens.Any(HasLocalPaint);
        var partitions = partitioned ? GetDrawPartitions(line, basis) : [];
        HashSet<int> excludedByCapture = [];
        HashSet<int> changedTokens = [];
        HashSet<int> rubyOnlyTokens = [];
        for (int i = 0; i < partitions.Length; i++)
        {
            if (capture?.ExcludedTokens?.Contains(line.Tokens[i].Id) == true)
            {
                if (!partitions[i].CanTransformIndependently)
                    throw new PreparedFrameException("UnsupportedGlyphPartition", "元素图不能从共享字簇中移除字形。");
                changedTokens.Add(i); excludedByCapture.UnionWith(partitions[i].DrawUnitIndices); continue;
            }
            if (capture?.TokenId is { } selected && line.Tokens[i].Id != selected) continue;
            bool effect = capture?.TokenId == line.Tokens[i].Id || byToken?.ContainsKey(line.Tokens[i].Id) == true || byStyle?.ContainsKey(line.Tokens[i].Id) == true
                || HasTextPartitions(prepared, scene.BindingId!, line.Tokens[i].Id)
                || warpedFamilies?.ContainsKey(line.Tokens[i].Id) == true;
            if (inline is null && !partitions[i].CanTransformIndependently && line.Tokens[i].StyleOverride is { } overlay
                && (ResolveElementStyle(lineStyle, overlay) is var element && (element.Glow != lineStyle.Glow
                    || element.ResolveSung().Glow != lineStyle.ResolveSung().Glow
                    || HasGlow(lineStyle) && element.Opacity != lineStyle.Opacity)))
                throw new PreparedFrameException("UnsupportedGlyphPartition", "共享字簇不能独立应用元素外发光，不能将邻字纳入辉光蒙版。");
            bool source = !effect && inline is null && HasLocalPaint(line.Tokens[i]) && partitions[i].CanTransformIndependently;
            if (!effect && !source) continue;
            if (byToken?.ContainsKey(line.Tokens[i].Id) != true && byStyle?.ContainsKey(line.Tokens[i].Id) != true
                && capture?.TokenId is null
                && prepared?.BaseStyles.Any(item => item.Target.BindingId.Value == scene.BindingId
                    && item.Target.TokenId.Value == line.Tokens[i].Id) != true
                && !HasBaseDecorations(prepared, scene.BindingId!, line.Tokens[i].Id)
                && prepared?.GetOpacityPartitions(new(scene.BindingId!))?[new(line.Tokens[i].Id)].Any(static item => item.RubyId is null) != true
                && (HasOnlyRubyWarp(warpedFamilies?.GetValueOrDefault(line.Tokens[i].Id))
                    || warpedFamilies?.ContainsKey(line.Tokens[i].Id) != true
                        && HasOnlyRubyPartitions(prepared, scene.BindingId!, line.Tokens[i].Id)))
            {
                changedTokens.Add(i); rubyOnlyTokens.Add(i); continue;
            }
            if (!partitions[i].CanTransformIndependently)
                throw new PreparedFrameException("UnsupportedGlyphPartition", "实际绘制的字簇不能独立变形。");
            changedTokens.Add(i);
        }
        HashSet<int> changedBaseTokens = rubyOnlyTokens.Count == 0 ? changedTokens : [.. changedTokens.Except(rubyOnlyTokens)];
        foreach (int i in changedTokens)
        {
            var id = line.Tokens[i].Id;
            if (capture?.ExcludedTokens?.Contains(id) == true) continue;
            var target = byToken?.GetValueOrDefault(id)?.Target ?? byStyle?.GetValueOrDefault(id)?.Target;
            if (target is not null && !prepared!.Scene.TokenGeometries.Single(item => item.WithRuby == target).BaseGeometry.CanTransformIndependently)
                throw new PreparedFrameException("UnsupportedGlyphPartition", "准备帧禁止独立绘制共享字簇。");
        }

        List<TextRun> runs = [];
        if (!partitioned) runs.Add(new(null, null, lineStyle, default, Fx.Affine2.Identity));
        else if (capture?.TokenId is not null && capture.ExcludedTokens is not { Count: > 0 } && changedBaseTokens.Count == 1)
        {
            // 仅捕获一个已验证可独立绘制的元素。直接使用整行分区，避免为每个部件
            // 重建字形到元素的反向字典并遍历其余单元。空白元素仍然不绘制。
            int index = changedBaseTokens.First();
            var units = partitions[index].DrawUnitIndices;
            if (!units.IsEmpty) AddRuns(index, null, units);
        }
        else
        {
            Dictionary<int, int> changedUnitToToken = [];
            foreach (int index in changedBaseTokens)
                if (capture?.ExcludedTokens?.Contains(line.Tokens[index].Id) != true)
                    foreach (int unit in partitions[index].DrawUnitIndices) changedUnitToToken[unit] = index;

            var remaining = ImmutableArray.CreateBuilder<int>();
            HashSet<int> drawn = [];
            for (int unit = 0; unit < shaped.DrawUnits.Length; unit++)
            {
                if (excludedByCapture.Contains(unit)) continue;
                if (!changedUnitToToken.TryGetValue(unit, out int index))
                {
                    if (capture?.TokenId is null) remaining.Add(unit);
                    continue;
                }
                Flush();
                if (drawn.Add(index)) AddRuns(index, null, partitions[index].DrawUnitIndices);
            }
            Flush();
            void Flush()
            {
                if (remaining.Count == 0) return;
                runs.Add(new(null, null, lineStyle, remaining.ToImmutable(), Fx.Affine2.Identity));
                remaining.Clear();
            }
        }
        if (inline is not null) runs = ApplyInlinePaint(inline, runs);
        if (layout.HasMixedFonts && (inline is null || !ReferenceEquals(shaped, basis))) runs = ApplyLyricFonts(layout, runs);
        int baseRuns = runs.Count;
        foreach (var entry in ruby)
        {
            string id = line.Tokens[entry.TokenIndex].Id;
            if (capture?.TokenId is { } selected && id != selected || capture?.ExcludedTokens?.Contains(id) == true) continue;
            AddRuns(entry.TokenIndex, entry, default);
        }

        if (capture?.Part is { } partToReplace && capture.Budget?.ReplacedUnits is { } replaced)
            RemoveReplacedUnits(runs, shaped.DrawUnits.Length, replaced, partToReplace);
        if (prepared is { Projections.IsEmpty: false })
        {
            ApplyLineProjection(prepared, scene, runs);
            if (runs.Count > 1) runs = [.. runs.OrderBy(run => run.Depth)];
        }
        // 每个绘制单元只乘一次行和字簇因子。零因子单元在建批时已移除，不参与邻字辉光内扣。
        for (int i = 0; i < runs.Count; i++)
        {
            var run = runs[i];
            double factor = lineOpacity * run.OpacityFactor;
            if (factor != 1) runs[i] = run with
            {
                Style = run.Style with { Opacity = (float)(run.Style.Opacity * factor) },
                OpacityFactor = factor, OriginalOpacity = run.Style.Opacity,
            };
        }

        void AddRuns(int index, RubyLayout? entry, ImmutableArray<int> units)
        {
            string id = line.Tokens[index].Id;
            var style = byStyle?.GetValueOrDefault(id) is { } output ? prepared!.GetTokenDrawingStyle(output.Target)
                : line.Tokens[index].Resolution is { } resolution ? StaticStyleProjection.DrawingSeed(resolution.Style)
                : line.Tokens[index].StyleOverride is { } overlay ? ResolveElementStyle(lineStyle, overlay) : lineStyle;
            var planned = PlanTextRuns(prepared, scene, index, entry, style, units,
                byToken?.GetValueOrDefault(id)?.LocalMatrix ?? Fx.Affine2.Identity, warpedFamilies?.GetValueOrDefault(id),
                !raw || capture!.WeightClusters);
            if (capture?.Budget?.MaterialSlice is { } slice && slice.Family.TokenId.Value == id
                && slice.Family.BindingId.Value == scene.BindingId)
                planned = FilterClusterSlice(slice, planned, entry?.Id);
            if (capture?.Budget?.CaptureCluster is not { } cluster) { runs.AddRange(planned); return; }
            if (cluster.TokenId.Value != id || cluster.RubyId?.Value != entry?.Id) return;
            // 从原整形结果中选单元，不裁矩形，避免相邻字、斜体交叠和注音串入。
            foreach (var run in planned)
                if (run.Units.IsDefault || run.Units.Contains(cluster.UnitIndex))
                    runs.Add(run with { Units = [cluster.UnitIndex] });
        }

        // 有辉光、或在多批次绘制下存在阴影／描边时，按与图像协调器一致的部件顺序绘制整域（辉光 → 阴影 → 描边 → 填充），
        // 避免变形或独立绘制字簇的阴影／描边／辉光盖住邻字填充，且每层内部均按阅读顺序绘制。
        if (capture is null || capture is { Source: Core.Effects.GraphInputSource.TargetColor, Part: null })
        {
            bool hasGlow = capture?.Recipe.IncludeGlow != false && (AnyLineStyle(HasGlow, includeLeadIn: true)
                || runs.Any(run => !run.TransientGlows.IsDefaultOrEmpty));
            bool hasShadow = capture?.Recipe.IncludeShadow != false && (AnyLineStyle(HasShadow)
                || runs.Any(run => !run.TransientShadows.IsDefaultOrEmpty));
            bool hasStroke = capture?.Recipe.IncludeStroke != false && AnyLineStyle(HasStroke);
            bool splitParts = hasGlow || (hasShadow || hasStroke) && (baseRuns > 1 || runs.Count - baseRuns > 1);
            if (splitParts)
            {
                var original = capture ?? new CapturePaint(Core.Effects.GraphInputSource.TargetColor,
                    new(true, true, true, false, SceneCaptureRegion.FillAndStroke), null);
                bool hasRuby = ruby.Count > 0 && original.Recipe.IncludeRuby;
                foreach (var part in ColorPartOrder)
                {
                    // 原样描边部件已含全部各圈，外圈部件只供描边槽有材质的图场景单独捕获。
                    if (part is SceneColorPart.BaseOuterStroke or SceneColorPart.RubyOuterStroke) continue;
                    if (!hasRuby && CapturePaint.IsRuby(part)) continue;
                    if (!hasGlow && part is SceneColorPart.BaseGlow or SceneColorPart.RubyGlow) continue;
                    if (!hasShadow && part is SceneColorPart.BaseShadow or SceneColorPart.RubyShadow) continue;
                    if (!hasStroke && part is SceneColorPart.BaseStroke or SceneColorPart.RubyStroke) continue;
                    var recipe = original.Recipe with
                    {
                        IncludeStroke = original.Recipe.IncludeStroke && part is SceneColorPart.BaseStroke or SceneColorPart.RubyStroke,
                        IncludeShadow = original.Recipe.IncludeShadow && part is SceneColorPart.BaseShadow or SceneColorPart.RubyShadow,
                        IncludeGlow = part is SceneColorPart.BaseGlow or SceneColorPart.RubyGlow,
                    };
                    DrawPass(original with { Part = part, Recipe = recipe });
                }
                return;
            }
        }

        DrawPass(capture);

        void DrawPass(CapturePaint? passCapture)
        {
            if (passCapture?.GlowOnly == true)
            {
                DrawGlowPass(canvas, request, scene, shaped, basis, options, lineStyle, origin, baseline, antialias, resources, passCapture, runs);
                return;
            }
            foreach (var run in runs)
            {
                if (passCapture?.IncludesGlyph(run.Ruby is not null) == false) continue;
                // 材质附加蒙版只包含字簇乘数，行与字族透明度由材质执行器统一应用。
                bool attenuate = run.OpacityFactor != 1 && passCapture?.WeightClusters == true;
                using var restore = attenuate ? new SKAutoCanvasRestore(canvas, false) : null;
                using var alpha = attenuate ? SaveOpacity(canvas, run.OpacityFactor, passCapture, "CaptureTextOpacity") : null;
                ProjectTextRun(canvas, request, run, shaped, origin, baseline, resources, passCapture, (surface, paint) =>
                {
                    if (run.Ruby is { } entry)
                        DrawRuby(surface, [entry], sample, line, lineStyle, composition, origin, baseline, antialias, run.Style, paint,
                            run.Units, span, run.TransientShadows, run.OriginalOpacity);
                    else DrawBase(surface, paint, run);
                });
            }
        }

        void DrawBase(SKCanvas surface, CapturePaint? paint, TextRun run)
        {
            var style = run.Style;
            var font = run.FontOptions ?? options;
            if (line.Lyric is null)
            {
                DrawStyledLine(surface, shaped, font, origin, baseline, style.UnsungColor, style.UnsungFill.Gradient,
                    style, composition, antialias, run.Units, paint, lineSpan: span,
                    transientShadows: run.TransientShadows, originalOpacity: run.OriginalOpacity);
                return;
            }
            var scope = run.Token is { } index ? sample with { Tokens = [sample.Tokens.Single(item => item.Index == index)] } : sample;
            bool transientState = paint?.Recipe.IncludeShadow != false && TransientShadowsDiffer(run.TransientShadows)
                || prepared is { GlyphFaces.IsEmpty: false } && _geometry.LayoutEngine.GlyphsFor(shaped) is { } glyphs
                    && glyphs.Values.Any(g => g.HasSweepLayers);
            using var wipe = BuildWipe(scope, basis, origin, surface.LocalClipBounds, transientState || WipeEdges(style, paint),
                item => item.Index == run.Token ? style.Wipe.FeatherRatio : FeatherRatio(lineStyle, line, item),
                lineStyle.FontSizePx, isolatedToken: run.Token is not null);
            _wipe.DrawWiped(surface, wipe, () => transientState || WipeStatesDiffer(style, paint) || run.Token is null &&
                line.Tokens.Any(token => token.StyleOverride is { } overlay && WipeStatesDiffer(ResolveElementStyle(lineStyle, overlay), paint)),
                paint, sung =>
                {
                    surface.Save();
                    if (run.Token is null)
                    {
                        foreach (TokenSample token in sample.Tokens)
                        {
                            if (changedBaseTokens.Contains(token.Index) || ElementOverlay(line, token) is not { } overlay) continue;
                            var box = ElementBox(origin, shaped, token, surface.LocalClipBounds, CapturePadding(lineStyle, overlay, paint));
                            if (box.Right > box.Left) surface.ClipRect(box, SKClipOperation.Difference);
                        }
                    }
                    DrawStyledLine(surface, shaped, font, origin, baseline,
                        sung ? style.SungColor : style.UnsungColor, sung ? style.SungFill.Gradient : style.UnsungFill.Gradient,
                        style, composition, antialias, run.Units, paint, sung, lineSpan: span, transientShadows: run.TransientShadows, originalOpacity: run.OriginalOpacity);
                    surface.Restore();
                    if (run.Token is null) DrawTokenOverrides(surface, shaped, font, sample, line, origin, baseline,
                        antialias, lineStyle, composition, sung, run.Units, changedBaseTokens, paint, span, lineOpacity);
                });
        }

        bool AnyLineStyle(Func<LyricStyle, bool> predicate, bool includeLeadIn = false)
            => predicate(lineStyle) || includeLeadIn && scene.LeadIn?.ResolvedStyle is { } hintStyle && predicate(hintStyle)
                || (inline is null
                    ? line.Tokens.Any(token => token.StyleOverride is { } overlay && predicate(ResolveElementStyle(lineStyle, overlay)))
                    : inline.Runs.Any(run => predicate(run.Style)))
                || prepared is not null && prepared.TokenStyles.Any(output => output.Target.BindingId.Value == scene.BindingId
                    && predicate(prepared.GetTokenDrawingStyle(output.Target)))
                || prepared is { ClusterStyles.IsEmpty: false } && runs.Any(run => predicate(run.Style))
                || prepared is not null && prepared.BaseStyles.Any(output => output.Target.BindingId.Value == scene.BindingId
                    && predicate(prepared.GetBaseDrawingStyle(output.Target)));
    }
}
