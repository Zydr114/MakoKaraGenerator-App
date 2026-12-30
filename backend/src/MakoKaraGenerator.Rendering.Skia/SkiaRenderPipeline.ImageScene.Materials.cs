using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using static MakoKaraGenerator.Rendering.Skia.SkiaColors;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private ImageGraphResult? ExecuteObjectMaterial(RenderRequest request, ObjectMaterialBinding binding, SceneMaterialProgram program,
        SceneColorPart part, bool? sung, ImageObjectState state, SkiaGraphSurface? below, WipeBandProbe? wipeBand = null, GraphRect? outputBounds = null,
        SceneMaterialRegionCapture? layerCapture = null)
    {
        var output = request.ResolveTarget(); var composition = request.Project.Composition;
        var regionKind = PreparedMaterialSlots.IsStroke(binding.Slot) ? SceneCaptureRegion.Stroke : SceneCaptureRegion.Fill;
        var context = new ImageGraphFrameContext(request.TimeUs, composition.CanvasWidth, composition.CanvasHeight,
            MaterialTargetBounds(state.TargetRegion, program),
            output.ScaleXOf(composition), output.ScaleYOf(composition), binding.Material.Parameters, request.TransparentBackground)
            { Uniforms = binding.Material.Uniforms };
        context = BindObjectCoordinates(request, context, program.Graph.Plan, binding.CaptureTarget,
                (binding.Owner as PreparedMaterialOwner.Script)?.InstanceId, CapturePaint.IsRuby(part), binding.Cluster);
        var definition = program.Package.GetMaterialDefinition(binding.Material.Handle);
        var (opacity, weightClusters) = MaterialWeights(request, binding.CaptureTarget, part);
        int strokeIndex = regionKind == SceneCaptureRegion.Stroke ? PreparedMaterialSlots.StrokeIndex(binding.Slot) : 0;
        var declarations = program.Graph.ActiveInputs(context with { Transparent = false });
        bool transparentFallback = context.Transparent && declarations.Any(input => input.BackgroundRequirement != GraphBackgroundRequirement.None);
        // 仅在图声明了 TargetColor 输入或需要走材质回退时才分配并绘制包内兜底色，避免为纯覆盖材质白白分配整框 RGBA16F 表面。
        bool needsTargetColor = transparentFallback;
        if (!transparentFallback)
            foreach (var input in declarations)
            {
                var source = input.ChoiceParameter is { } choice ? input.Choices[context.Parameters.GetEnum(choice)] : input.Source;
                if (source == GraphInputSource.TargetColor) { needsTargetColor = true; break; }
            }
        // 在正式预览/导出且启用 SkipKnownEmptyParts 时，用确定性扫字侧预判 + CaptureDrawProbe 跳过完全为空的扫字侧（保持 captureBounds = state.Bounds 以确保逐像素零漂移）。
        bool skipEmptyWipeSide = layerCapture is null && SkipKnownEmptyParts && !_graphPixelChecks && !transparentFallback;
        if (skipEmptyWipeSide && sung is bool side && wipeBand?.Seen != true
            && IsMaterialWipeSideDefinitelyEmpty(request, binding.CaptureTarget, part, side))
            return null;
        var coverageProbe = skipEmptyWipeSide ? new CaptureDrawProbe() : null;
        using var captured = layerCapture is not null ? default(MaterialRegionCaptureResult?)
            : CaptureSceneMaterialRegionCore(request, binding.CaptureTarget, part, definition.Fallback, sung,
            state.Bounds, state.Budget, state.Resources, wipeBand, strokeIndex, captureFallbackColor: needsTargetColor,
            coverageProbe: coverageProbe, weightClusters: weightClusters, transparentMaterialBypass: transparentFallback);
        if (coverageProbe is { Drew: false })
            return null;
        var region = layerCapture?.Region ?? captured!.Value.Region;
        var weightedRegion = layerCapture?.WeightedRegion ?? captured?.WeightedRegion;
        SkiaGraphSurface? fallbackColor = layerCapture?.TargetColor ?? captured?.TargetColor;
        Dictionary<string, SkiaGraphInput> inputs = new(StringComparer.Ordinal);
        List<SkiaGraphSurface>? owned = null;
        Dictionary<GraphInputSource, SkiaGraphSurface>? backgrounds = null;
        var images = _imageEffects!.GetMaterialImages(binding.Material.Handle);
        try
        {
            // 透明模式由材质执行器整体回退；不要求本已不存在的背景。
            if (!transparentFallback)
            {
                foreach (var input in program.Graph.ActiveInputs(context))
                {
                    var source = input.ChoiceParameter is { } choice ? input.Choices[context.Parameters.GetEnum(choice)] : input.Source;
                    if (source == GraphInputSource.TargetColor) inputs.Add(input.Id, new(fallbackColor!, source));
                    else if (source == GraphInputSource.TargetRegionCoverage) inputs.Add(input.Id, new(region, source));
                    else if (SceneCaptureChannels.IsSupported(source))
                    {
                        var recipe = program.GetInputRecipe(input.Id, regionKind);
                        var surface = CaptureSceneTargetCore(request, binding.CaptureTarget, recipe, source, state.Bounds, state.Budget, state.Resources, true);
                        (owned ??= []).Add(surface); inputs.Add(input.Id, new(surface, source));
                    }
                    else if (source == GraphInputSource.BackdropBelow)
                    {
                        if (state.Backdrop is null && below is null && state.Resources.DrawTextSurface is not null)
                            throw new PreparedFrameException("TextSurfaceBackdropCycle", "上游文字表面的材质不能读取可能包含该文字副本的 BackdropBelow。");
                        inputs.Add(input.Id, new(ResolveImageBelow(request, state, binding.Owner, below), source));
                    }
                    else if (source is GraphInputSource.BackgroundColor or GraphInputSource.BackgroundMedia)
                    {
                        if (SkiaBackgroundFrameController.BackgroundInput(input, source, Background) is { } background) inputs.Add(input.Id, background);
                    }
                    else if (source == GraphInputSource.ResourceImage && images.TryGetValue(input.Id, out var image)) inputs.Add(input.Id, image);
                }
                if (fallbackColor is null && CompiledImageGraph.MissingRequiredMedia(context, declarations, inputs).Length > 0)
                {
                    fallbackColor = CaptureSceneMaterialFallbackColor(request, binding.CaptureTarget, part, definition.Fallback, sung,
                            state.Bounds, state.Budget, state.Resources, wipeBand, strokeIndex);
                    (owned ??= []).Add(fallbackColor);
                }
            }
            return program.Package.ExecuteMaterialShared(binding.Material.Handle, regionKind, context, region, fallbackColor,
                inputs, opacity * (binding.Layer?.Write.Opacity ?? 1), state.Resources, state.AuthorGraphs, outputBounds, request.CancellationToken, weightedRegion);
        }
        finally
        {
            if (owned is not null)
                foreach (var surface in owned) surface.Dispose();
            if (backgrounds is not null)
                foreach (var (source, surface) in backgrounds) state.Backgrounds.Return(source, surface);
        }

        // 同一对象各次执行的捕获框与请求相同，背景捕获可共用（见 ObjectBackgroundCache）。
        SkiaGraphSurface? Background(GraphInputSource source)
        {
            backgrounds ??= [];
            if (!backgrounds.TryGetValue(source, out var surface))
            {
                surface = state.Backgrounds.Take(source) ?? CaptureSceneBackground(request, source, state.Bounds, state.Budget, state.Resources);
                if (surface is not null) backgrounds.Add(source, surface);
            }
            return surface;
        }
    }

    private static (double Opacity, bool WeightClusters) MaterialWeights(RenderRequest request,
        SceneCaptureTarget capture, SceneColorPart part)
    {
        var target = capture switch
        {
            SceneCaptureTarget.Base basic => basic.Target,
            SceneCaptureTarget.Token token => new BaseTokenTarget(token.Target.TokenId, token.Target.BindingId),
            _ => null,
        };
        var prepared = request.PreparedFrame!;
        bool weightClusters = target is not null && prepared.GetOpacityPartitions(target.BindingId)?[target.TokenId]
            .Any(item => (item.RubyId is not null) == CapturePaint.IsRuby(part)) == true;
        // 标记样式alpha已在共同opacity；元素自身alpha单独烘入颜色／擦除，各一次。
        double opacity = capture switch
        {
            SceneCaptureTarget.Base basic => request.PreparedFrame!.GetBaseAppearance(basic.Target).Opacity,
            SceneCaptureTarget.Token token => request.PreparedFrame!.GetEffectiveTokenDrawingStyle(token.Target).Opacity,
            _ => 1,
        };
        if (target is not null)
        {
            var line = prepared.HierarchyScene.Lines.Single(item => item.BindingId == target.BindingId.Value);
            opacity *= prepared.GetLineOpacity(new(new(line.Content.Id), target.BindingId));
            if (LeadInSyntheticTokenId.TryParse(target.TokenId.Value, out var cue, out int index)
                && line.LeadIn is { } lead && lead.CueId == cue && index < lead.Units.Length)
                opacity *= lead.GroupBlinkOpacity * lead.Units[index].UnitOpacity;
        }
        return (opacity, weightClusters);
    }

    /// <summary>同一行／标记的多次材质执行（未唱／已唱、正文／注音）共用背景捕获，而非每次重画整框背景。</summary>
    /// <remarks>
    /// 执行期间取出独占；空闲时登记为可回收，预算不足时先被释放，因此不新增预算失败。
    /// 对象的部件全部加入后即清空，不把占用带进图效果与层组装阶段。
    /// </remarks>
    private sealed class ObjectBackgroundCache(ImageSurfaceBudgetFrame resources) : IDisposable
    {
        private readonly Dictionary<GraphInputSource, (SkiaGraphSurface Surface, IDisposable Reclaim)> _idle = [];

        internal SkiaGraphSurface? Take(GraphInputSource source)
        {
            if (!_idle.Remove(source, out var entry)) return null;
            entry.Reclaim.Dispose();
            return entry.Surface;
        }

        internal void Return(GraphInputSource source, SkiaGraphSurface surface)
        {
            if (_idle.ContainsKey(source) || resources.Closed) { surface.Dispose(); return; }
            var reclaim = resources.RegisterReclaimable(surface.Image.Handle, () => Evict(source, surface));
            _idle.Add(source, (surface, reclaim));
        }

        private void Evict(GraphInputSource source, SkiaGraphSurface surface)
        {
            if (_idle.TryGetValue(source, out var entry) && ReferenceEquals(entry.Surface, surface)) _idle.Remove(source);
            surface.Dispose();
        }

        public void Dispose()
        {
            foreach (var (surface, reclaim) in _idle.Values) { reclaim.Dispose(); surface.Dispose(); }
            _idle.Clear();
        }
    }
    private static double MaterialCommonOpacity(RenderRequest request, ImageEffectTarget member)
    {
        var scene = request.PreparedFrame!.HierarchyScene;
        double opacity = member switch
        {
            ImageEffectTarget.Token => 1d,
            ImageEffectTarget.Mark mark => scene.TextMarks.Single(item => item.NodeId == mark.Target.NodeId.Value && item.CueId == mark.Target.CueId.Value).Opacity
                * request.PreparedFrame.GetEffectiveMarkAppearance(mark.Target).Opacity,
            _ => throw new PreparedFrameException("InvalidMaterialRegionTarget", "材质没有独立行或组区域。"),
        };
        return ToOpacityByte((float)opacity) / 255d;
    }

    /// <summary>
    /// 在分配 2016×1176 材质覆盖表面之前，保守预判单元素/前奏成员的已唱或未唱侧是否必然为空（留足 0.5 秒羽化安全边界）。
    /// 处于边界窗口内时返回 false，交由 <see cref="CaptureDrawProbe"/> 精确判定，保证逐像素零漂移。
    /// </summary>
    private static bool IsMaterialWipeSideDefinitelyEmpty(RenderRequest request, SceneCaptureTarget target, SceneColorPart part, bool sungSide)
    {
        if (CapturePaint.IsRuby(part) || request.PreparedFrame is not { } prepared) return false;
        (string tokenId, string bindingId)? targetInfo = target switch
        {
            SceneCaptureTarget.Token t => (t.Target.TokenId.Value, t.Target.BindingId.Value),
            SceneCaptureTarget.Base b => (b.Target.TokenId.Value, b.Target.BindingId.Value),
            _ => null,
        };
        if (targetInfo is not var (tokenId, bindingId)) return false;

        var line = prepared.HierarchyScene.Lines.FirstOrDefault(candidate => candidate.BindingId == bindingId);
        if (line is null) return false;

        if (LeadInSyntheticTokenId.TryParse(tokenId, out string? cue, out int unitIndex))
        {
            if (line.LeadIn is { } lead && lead.CueId == cue && (uint)unitIndex < (uint)lead.Units.Length)
            {
                var unit = lead.Units[unitIndex];
                // 仅当整条前奏明确全未唱或全已唱且无过渡进展时预跳过，避免误判前奏渐变/羽化。
                return sungSide
                    ? !unit.IsElapsed && unit.WipeProgress <= 0d && lead.NormalizedProgress <= 0d
                    : unit.IsElapsed && unit.WipeProgress >= 1d && lead.NormalizedProgress >= 1d;
            }
            return false;
        }

        if (!line.Frame.HasTokens || !line.Frame.TokensMatchLineText) return false;
        var source = line.Content;
        if (source.Lyric is null) return sungSide;
        long timeUs = request.TimeUs;
        int tokenIdx = -1;
        for (int i = 0; i < source.Tokens.Length; i++)
        {
            if (string.Equals(source.Tokens[i].Id, tokenId, StringComparison.Ordinal)) { tokenIdx = i; break; }
        }
        if (tokenIdx < 0) return false;

        int samplePos = -1;
        for (int i = 0; i < line.Frame.Tokens.Length; i++)
        {
            if (line.Frame.Tokens[i].Index == tokenIdx) { samplePos = i; break; }
        }
        if (samplePos < 0) return false;

        var sample = line.Frame.Tokens[samplePos];
        if (sample.Source != ProgressSource.FromToken || sample.Bridge is not null || sample.ActiveSegment is not null) return false;
        var range = sample.Time ?? source.Tokens[tokenIdx].Time;
        if (range is not { } tr || tr.EndUs <= tr.StartUs) return false;
        // 按元素自身持续时间放大羽化安全边际（覆盖极窄字符长延音下的大羽化带宽）。
        long durationUs = tr.EndUs - tr.StartUs;
        long featherGuardUs = Math.Max(500_000L, durationUs * 4L);
        if (sungSide)
        {
            bool prevEmpty = samplePos == 0 || (line.Frame.Tokens[samplePos - 1].Source == ProgressSource.FromToken && line.Frame.Tokens[samplePos - 1].Progress <= 0d);
            return prevEmpty && sample.Progress <= 0d && timeUs < tr.StartUs - featherGuardUs;
        }
        bool nextFull = samplePos + 1 >= line.Frame.Tokens.Length || (line.Frame.Tokens[samplePos + 1].Source == ProgressSource.FromToken && line.Frame.Tokens[samplePos + 1].Progress >= 1d);
        return nextFull && sample.Progress >= 1d && timeUs > tr.EndUs + featherGuardUs;
    }
    private static void RejectRawMaterialColor(RenderRequest request, SceneCaptureTarget target, ImmutableArray<SceneDrawItem> selected = default)
    {
        if (request.PreparedFrame is not { } prepared || prepared.Materials.IsEmpty && prepared.BaseMaterials.IsEmpty && prepared.ClusterMaterials.IsEmpty && prepared.MaterialLayers.IsEmpty) return;
        if (selected.IsDefault) selected = SelectCaptureItems(prepared.HierarchyScene, target, new(true, true, true, true, SceneCaptureRegion.FillAndStroke));
        bool clusterMaterial = prepared.ClusterMaterials.Any(binding => target switch
        {
            SceneCaptureTarget.Base basic => binding.Target.RubyId is null && binding.Target.TokenId == basic.Target.TokenId
                && binding.Target.BindingId == basic.Target.BindingId,
            SceneCaptureTarget.Token token => binding.Target.TokenId == token.Target.TokenId && binding.Target.BindingId == token.Target.BindingId,
            _ => selected.Any(item => item.Line?.BindingId == binding.Target.BindingId.Value),
        });
        bool baseMaterial = prepared.BaseMaterials.Any(binding => target switch
        {
            SceneCaptureTarget.Base basic => binding.Target == basic.Target,
            SceneCaptureTarget.Token token => binding.Target == new BaseTokenTarget(token.Target.TokenId, token.Target.BindingId),
            _ => selected.Any(item => item.Line?.BindingId == binding.Target.BindingId.Value),
        });
        bool familyMaterial = prepared.Materials.Any(binding => target switch
        {
            SceneCaptureTarget.Base basic => !prepared.BaseAppearances.ContainsKey(basic.Target)
                && binding.Target == new ImageEffectTarget.Token(new(basic.Target.TokenId, basic.Target.BindingId)),
            SceneCaptureTarget.Token token => binding.Target == new ImageEffectTarget.Token(token.Target),
            _ => selected.Any(item => Belongs(binding.Target, item)),
        });
        bool layered = prepared.MaterialLayers.Any(layer => layer.Write.Opacity > 0 && (target switch
        {
            SceneCaptureTarget.Base basic => layer.Target == new ImageEffectTarget.Token(new(basic.Target.TokenId, basic.Target.BindingId)),
            SceneCaptureTarget.Token token => layer.Target == new ImageEffectTarget.Token(token.Target),
            _ => selected.Any(item => Belongs(layer.Target, item)),
        }));
        if (clusterMaterial || baseMaterial || familyMaterial || layered)
            throw new PreparedFrameException("MaterialProcessedCaptureRequired", "最终材质颜色须从主画布处理后的部件读取，原始捕获不能返回白色几何种子。");
    }
}
