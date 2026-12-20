using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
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
            var line = prepared.Scene.Lines.Single(item => item.BindingId == output.Target.BindingId.Value).Frame.Line!;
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
            var line = prepared.Scene.Lines.Single(item => item.BindingId == output.Target.BindingId.Value).Frame.Line!;
            ValidateGradients(style, _geometry.GetLineLayout(line, style).Shaped);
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
    private sealed record LinePartitions(LyricLine Line, ShapedLine Shaped, ImmutableArray<DrawUnitPartition> Partitions);
    private LinePartitions? _lastPartitions;

    private ImmutableArray<DrawUnitPartition> GetDrawPartitions(LyricLine line, ShapedLine shaped)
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

    private void DrawChangedFamilies(SKCanvas canvas, RenderRequest request, PreparedRenderFrame? prepared, SceneLineSample scene,
        ShapedLine shaped, TextLayoutOptions options, IReadOnlyList<RubyLayout> ruby,
        LyricStyle lineStyle, Composition composition, float origin, float baseline, bool antialias,
        Dictionary<string, Fx.TokenFamilyTransform>? byToken, Dictionary<string, Fx.TokenFamilyStyle>? byStyle, CapturePaint? capture = null,
        Dictionary<string, Fx.TokenGeometrySample>? warpedFamilies = null, ImageSurfaceBudgetFrame? resources = null)
    {
        var sample = scene.Frame; var line = sample.Line!;
        var span = SharedGradientSpan(scene);
        DrawLeadIn(canvas, request, scene, capture, byToken, byStyle, warpedFamilies, resources);

        var partitions = GetDrawPartitions(line, shaped);
        HashSet<int> excludedByCapture = [];
        HashSet<int> changedTokens = [];
        HashSet<int> rubyOnlyTokens = [];
        for (int i = 0; i < line.Tokens.Length; i++)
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
            if (!partitions[i].CanTransformIndependently && line.Tokens[i].StyleOverride is { } overlay
                && (ResolveElementStyle(lineStyle, overlay) is var element && (element.Glow != lineStyle.Glow
                    || element.ResolveSung().Glow != lineStyle.ResolveSung().Glow
                    || HasGlow(lineStyle) && element.Opacity != lineStyle.Opacity)))
                throw new PreparedFrameException("UnsupportedGlyphPartition", "共享字簇不能独立应用元素外发光，不能将邻字纳入辉光蒙版。");
            bool source = TokenStyleSupport.HasDrawableOverride(line.Tokens[i].StyleOverride) && partitions[i].CanTransformIndependently;
            if (!effect && !source) continue;
            if (byToken?.ContainsKey(line.Tokens[i].Id) != true && byStyle?.ContainsKey(line.Tokens[i].Id) != true
                && capture?.TokenId is null
                && prepared?.BaseStyles.Any(item => item.Target.BindingId.Value == scene.BindingId
                    && item.Target.TokenId.Value == line.Tokens[i].Id) != true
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
        HashSet<int> changedBaseTokens = [.. changedTokens.Except(rubyOnlyTokens)];
        for (int i = 0; i < line.Tokens.Length; i++)
        {
            if (!changedTokens.Contains(i)) continue;
            var id = line.Tokens[i].Id;
            if (capture?.ExcludedTokens?.Contains(id) == true) continue;
            var target = byToken?.GetValueOrDefault(id)?.Target ?? byStyle?.GetValueOrDefault(id)?.Target;
            if (target is not null && !prepared!.Scene.TokenGeometries.Single(item => item.WithRuby == target).BaseGeometry.CanTransformIndependently)
                throw new PreparedFrameException("UnsupportedGlyphPartition", "准备帧禁止独立绘制共享字簇。");
        }

        Dictionary<int, int> changedUnitToToken = [];
        int activeChangedBaseTokens = 0;
        bool hasInternalBaseSplit = false;
        foreach (int tokenIndex in changedBaseTokens)
        {
            string id = line.Tokens[tokenIndex].Id;
            if (capture?.ExcludedTokens?.Contains(id) == true) continue;
            activeChangedBaseTokens++;
            foreach (int unitIndex in partitions[tokenIndex].DrawUnitIndices)
                changedUnitToToken[unitIndex] = tokenIndex;
            if (!hasInternalBaseSplit && (warpedFamilies?.ContainsKey(id) == true
                || prepared is not null && prepared.ClusterTransforms.Any(item => item.Target.RubyId is null
                    && item.Target.BindingId.Value == scene.BindingId && item.Target.TokenId.Value == id)))
                hasInternalBaseSplit = true;
        }
        bool hasRemainingBase = capture?.TokenId is null
            && Enumerable.Range(0, shaped.DrawUnits.Length).Any(u => !excludedByCapture.Contains(u) && !changedUnitToToken.ContainsKey(u));
        bool hasMultipleBaseBatches = hasInternalBaseSplit || (hasRemainingBase ? 1 : 0) + activeChangedBaseTokens > 1;

        bool hasMultipleRubyBatches = false;
        if (ruby.Count > 0 && capture?.Recipe.IncludeRuby != false)
        {
            bool hasUnchangedRuby = false;
            int activeChangedRuby = 0;
            foreach (var entry in ruby)
            {
                string id = line.Tokens[entry.TokenIndex].Id;
                if (capture?.TokenId is { } selected && id != selected) continue;
                if (capture?.ExcludedTokens?.Contains(id) == true) continue;
                if (!changedTokens.Contains(entry.TokenIndex)) hasUnchangedRuby = true;
                else
                {
                    activeChangedRuby++;
                    if (warpedFamilies?.ContainsKey(id) == true
                        || prepared is not null && prepared.ClusterTransforms.Any(item => item.Target.RubyId?.Value == entry.Id
                            && item.Target.BindingId.Value == scene.BindingId && item.Target.TokenId.Value == id))
                        hasMultipleRubyBatches = true;
                }
            }
            if ((hasUnchangedRuby ? 1 : 0) + activeChangedRuby > 1) hasMultipleRubyBatches = true;
        }

        // 有辉光、或在多批次绘制下存在阴影／描边时，按与图像协调器一致的部件顺序绘制整域（辉光 → 阴影 → 描边 → 填充），
        // 避免变形或独立绘制字簇的阴影／描边／辉光盖住邻字填充，且每层内部均按阅读顺序绘制。
        if (capture is null || capture is { Source: Core.Effects.GraphInputSource.TargetColor, Part: null })
        {
            bool hasGlow = capture?.Recipe.IncludeGlow != false && AnyLineStyle(HasGlow, includeLeadIn: true);
            bool hasShadow = capture?.Recipe.IncludeShadow != false && AnyLineStyle(HasShadow);
            bool hasStroke = capture?.Recipe.IncludeStroke != false && AnyLineStyle(HasStroke);
            bool splitParts = hasGlow || (hasShadow || hasStroke) && (hasMultipleBaseBatches || hasMultipleRubyBatches);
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
            // 严格按阅读顺序绘制基础字：连续未变形单元合批绘制，变化族在原地按自身顺序绘制（保持 Z(前) < Z(后)）。
            if (passCapture?.IncludesGlyph(false) != false)
            {
                WipePartition? remainingWipe = null;
                try
                {
                    var remainingRun = ImmutableArray.CreateBuilder<int>(shaped.DrawUnits.Length);
                    HashSet<int> drawnTokens = [];
                    for (int u = 0; u < shaped.DrawUnits.Length; u++)
                    {
                        if (excludedByCapture.Contains(u)) continue;
                        if (changedUnitToToken.TryGetValue(u, out int tokenIndex))
                        {
                            FlushRemaining();
                            if (drawnTokens.Add(tokenIndex)) DrawChangedTokenBase(tokenIndex, passCapture);
                        }
                        else if (passCapture?.TokenId is null)
                        {
                            remainingRun.Add(u);
                        }
                    }
                    FlushRemaining();

                    void FlushRemaining()
                    {
                        if (remainingRun.Count == 0) return;
                        var run = remainingRun.ToImmutable();
                        remainingRun.Clear();
                        remainingWipe ??= BuildWipe(sample, shaped, origin, canvas.LocalClipBounds, WipeEdges(lineStyle, passCapture),
                            token => FeatherRatio(lineStyle, line, token), options.FontSizePx);
                        _overlays.DrawLineGlow(canvas, shaped, options, origin, baseline, lineStyle, antialias, run, passCapture);
                        _wipe.DrawWiped(canvas, remainingWipe, () => WipeStatesDiffer(lineStyle, passCapture) || line.Tokens.Any(token => token.StyleOverride is { } overlay
                            && WipeStatesDiffer(ResolveElementStyle(lineStyle, overlay), passCapture)), passCapture, DrawRemainingRun);
                        void DrawRemainingRun(bool sung)
                        {
                            _overlays.DrawLineGlow(canvas, shaped, options, origin, baseline, lineStyle, antialias, run, passCapture, state: sung);
                            canvas.Save();
                            foreach (TokenSample token in sample.Tokens)
                            {
                                if (changedBaseTokens.Contains(token.Index) || ElementOverlay(line, token) is not { } overlay) continue;
                                var box = ElementBox(origin, shaped, token, canvas.LocalClipBounds, CapturePadding(lineStyle, overlay, passCapture));
                                if (box.Right > box.Left) canvas.ClipRect(box, SKClipOperation.Difference);
                            }
                            DrawStyledLine(canvas, shaped, options, origin, baseline,
                                sung ? lineStyle.SungColor : lineStyle.UnsungColor,
                                sung ? lineStyle.SungFill.Gradient : lineStyle.UnsungFill.Gradient,
                                lineStyle, composition, antialias, run, passCapture, sung, lineSpan: span);
                            canvas.Restore();
                            DrawTokenOverrides(canvas, shaped, options, sample, line, origin, baseline, antialias, lineStyle, composition, sung, run, changedBaseTokens, passCapture, span);
                        }
                    }
                }
                finally
                {
                    remainingWipe?.Dispose();
                }
            }

            // 注音同样严格按阅读顺序绘制，保持前注音 Z 序小于后注音。
            if (passCapture?.IncludesGlyph(true) != false && ruby.Count > 0)
            {
                List<RubyLayout> unchangedRubyRun = [];
                foreach (var entry in ruby)
                {
                    int index = entry.TokenIndex;
                    string id = line.Tokens[index].Id;
                    if (passCapture?.TokenId is { } selected && id != selected) continue;
                    if (passCapture?.ExcludedTokens?.Contains(id) == true) continue;
                    if (!changedTokens.Contains(index))
                    {
                        unchangedRubyRun.Add(entry);
                        continue;
                    }
                    FlushUnchangedRuby();
                    DrawChangedTokenRuby(entry, passCapture);
                }
                FlushUnchangedRuby();

                void FlushUnchangedRuby()
                {
                    if (unchangedRubyRun.Count == 0) return;
                    DrawRuby(canvas, unchangedRubyRun, sample, line, lineStyle, composition, origin, baseline, antialias, capture: passCapture, lineSpan: span);
                    unchangedRubyRun.Clear();
                }
            }
        }

        bool AnyLineStyle(Func<LyricStyle, bool> predicate, bool includeLeadIn = false)
            => predicate(lineStyle) || includeLeadIn && scene.LeadIn?.ResolvedStyle is { } hintStyle && predicate(hintStyle)
                || line.Tokens.Any(token => token.StyleOverride is { } overlay && predicate(ResolveElementStyle(lineStyle, overlay)))
                || prepared is not null && prepared.TokenStyles.Any(output => output.Target.BindingId.Value == scene.BindingId
                    && predicate(prepared.GetTokenDrawingStyle(output.Target)))
                || prepared is not null && prepared.BaseStyles.Any(output => output.Target.BindingId.Value == scene.BindingId
                    && predicate(prepared.GetBaseDrawingStyle(output.Target)));

        LyricStyle ResolveChangedStyle(int index, string id, out LyricFrameSample tokenSample)
        {
            var token = sample.Tokens.Single(item => item.Index == index);
            tokenSample = sample with { Tokens = [token] };
            var styleOutput = byStyle?.GetValueOrDefault(id);
            return styleOutput is not null ? prepared!.GetTokenDrawingStyle(styleOutput.Target)
                : ElementOverlay(line, token) is { } overlay ? ResolveElementStyle(lineStyle, overlay) : lineStyle;
        }

        void DrawChangedTokenBase(int index, CapturePaint? passCapture)
        {
            var id = line.Tokens[index].Id;
            var transform = byToken?.GetValueOrDefault(id);
            var warped = warpedFamilies?.GetValueOrDefault(id);
            var style = ResolveChangedStyle(index, id, out var tokenSample);
            canvas.Save();
            var matrix = transform?.LocalMatrix ?? Fx.Affine2.Identity;
            if (warped is null)
                canvas.Concat(new SKMatrix((float)matrix.A, (float)matrix.C, (float)matrix.Tx,
                    (float)matrix.B, (float)matrix.D, (float)matrix.Ty, 0, 0, 1));
            if (warped is not null)
            {
                DrawWarpedBasePartitions(canvas, request, scene, shaped, options, tokenSample, index,
                    style, lineStyle, composition, origin, baseline, antialias, passCapture, warped, resources);
                canvas.Restore(); return;
            }
            if (DrawBaseTextPartitions(canvas, prepared, scene, shaped, options, tokenSample, index,
                style, lineStyle, composition, origin, baseline, antialias, partitions[index].DrawUnitIndices, passCapture))
            {
                canvas.Restore(); return;
            }
            _overlays.DrawLineGlow(canvas, shaped, options, origin, baseline, style, antialias, partitions[index].DrawUnitIndices, passCapture);
            using (WipePartition wipe = BuildWipe(tokenSample, shaped, origin, canvas.LocalClipBounds, WipeEdges(style, passCapture),
                item => item.Index == index ? style.Wipe.FeatherRatio : FeatherRatio(lineStyle, line, item), options.FontSizePx, isolatedToken: true))
            {
                _wipe.DrawWiped(canvas, wipe, () => WipeStatesDiffer(style, passCapture), passCapture, sung =>
                {
                    _overlays.DrawLineGlow(canvas, shaped, options, origin, baseline, style, antialias, partitions[index].DrawUnitIndices, passCapture, state: sung);
                    DrawStyledLine(canvas, shaped, options, origin, baseline,
                        sung ? style.SungColor : style.UnsungColor,
                        sung ? style.SungFill.Gradient : style.UnsungFill.Gradient,
                        style, composition, antialias, partitions[index].DrawUnitIndices, passCapture, sung, lineSpan: span);
                });
            }
            canvas.Restore();
        }

        void DrawChangedTokenRuby(RubyLayout entry, CapturePaint? passCapture)
        {
            int index = entry.TokenIndex;
            var id = line.Tokens[index].Id;
            var transform = byToken?.GetValueOrDefault(id);
            var warped = warpedFamilies?.GetValueOrDefault(id);
            var style = ResolveChangedStyle(index, id, out _);
            canvas.Save();
            var matrix = transform?.LocalMatrix ?? Fx.Affine2.Identity;
            if (warped is null)
                canvas.Concat(new SKMatrix((float)matrix.A, (float)matrix.C, (float)matrix.Tx,
                    (float)matrix.B, (float)matrix.D, (float)matrix.Ty, 0, 0, 1));
            if (warped is not null)
            {
                DrawWarpedRubyPartitions(canvas, request, scene, entry, style, lineStyle, composition, origin, baseline, antialias, passCapture, warped, resources);
                canvas.Restore(); return;
            }
            if (DrawRubyTextPartitions(canvas, prepared, scene, entry, style, lineStyle, composition, origin, baseline, antialias, passCapture))
            {
                canvas.Restore(); return;
            }
            DrawRuby(canvas, [entry], sample, line, lineStyle, composition, origin, baseline, antialias, style, passCapture, lineSpan: span);
            canvas.Restore();
        }
    }
}
