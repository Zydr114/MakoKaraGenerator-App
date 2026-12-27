using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private void ApplyGroupImageBinding(RenderRequest request, PreparedImageEffectBinding binding, SceneImageGraphProgram program,
        ImageObjectState state, ImmutableArray<RenderImageEffectDiagnostic>.Builder diagnostics,
        ImmutableArray<RuntimeDiagnostic>.Builder sceneDiagnostics)
    {
        var scope = (ImageEffectTarget.Group)binding.Binding.Target;
        var context = CompositionContext(request, program.Bounds) with { Parameters = binding.Binding.Parameters, Uniforms = binding.Binding.Uniforms, Transforms = binding.Binding.Transforms };
        context = BindObjectCoordinates(request, context, program.Graph.Plan, new SceneCaptureTarget.Group(scope.Target), binding.InstanceId);
        Dictionary<string, SkiaGraphInput> inputs = new(StringComparer.Ordinal);
        Dictionary<(GraphInputSource, SceneCaptureRecipe), SkiaGraphSurface> captures = [];
        Dictionary<GraphInputSource, SkiaGraphSurface?> backgrounds = [];
        List<(IDisposable Owner, SkiaGraphSurface Surface)> temporary = [];
        HashSet<PartSource> selected = [];
        bool hasTargetInput = false;
        var external = _imageEffects!.GetImages(program.Handle);
        try
        {
            foreach (var declaration in program.Graph.ActiveInputs(context, () => _backgroundFrames.BackgroundMediaAvailable(request)))
            {
                request.CancellationToken.ThrowIfCancellationRequested();
                var source = declaration.ChoiceParameter is { } choice ? declaration.Choices[binding.Binding.Parameters.GetEnum(choice)] : declaration.Source;
                if (SceneCaptureChannels.IsSupported(source))
                {
                    hasTargetInput = true;
                    var recipe = program.GetInputRecipe(declaration.Id);
                    ColorLayer[]? layers = null;
                    if (source == GraphInputSource.TargetColor)
                    {
                        layers = SelectGroupLayers(request, state, scope, recipe, source);
                        selected.UnionWith(layers.SelectMany(layer => layer.Sources));
                    }
                    else
                    {
                        // 覆盖率遮罩直接由原始几何捕获，不读取已融合彩色图层；只记录其声明覆盖的部件供整图替换一致性检查。
                        selected.UnionWith(SelectGroupSources(request, state, scope, recipe, source));
                    }
                    if (!captures.TryGetValue((source, recipe), out var surface))
                    {
                        if (source == GraphInputSource.TargetColor)
                        {
                            // Color only: C_sel never contains B, even for replacement children.
                            var payload = ComposeClosedLayers(request, state, layers!); surface = payload.Color;
                            temporary.Add((payload, surface));
                        }
                        else
                        {
                            surface = CaptureSceneTarget(request, new SceneCaptureTarget.Group(scope.Target), recipe, source,
                                state.Bounds, program.Graph.Plan.Budget, state.Resources);
                            temporary.Add((surface, surface));
                        }
                        captures.Add((source, recipe), surface);
                    }
                    inputs.Add(declaration.Id, new(surface, source));
                }
                else if (source == GraphInputSource.BackdropBelow)
                {
                    var owner = new PreparedMaterialOwner.Script(binding.InstanceId, binding.ArtifactHash) { PackageIdentity = binding.PackageIdentity };
                    inputs.Add(declaration.Id, new(ResolveImageBelow(request, state, owner, null), source));
                }
                else if (source is GraphInputSource.BackgroundColor or GraphInputSource.BackgroundMedia)
                {
                    if (SkiaBackgroundFrameController.BackgroundInput(declaration, source, Background) is { } background) inputs.Add(declaration.Id, background);
                }
                else if (source == GraphInputSource.ResourceImage && external.TryGetValue(declaration.Id, out var image)) inputs.Add(declaration.Id, image);
            }
            // Explicit target inputs with an empty source union do not grant
            // permission to replace unrelated descendants. Preserve all closed C/E,
            // membership, order and owners after the complete frame preflight.
            if (hasTargetInput && selected.Count == 0)
            {
                sceneDiagnostics.Add(new(binding.InstanceId, binding.ArtifactHash, "RenderImageEffects", request.TimeUs,
                    new(DiagnosticSeverity.Info, "GroupImageEffectNoSelectedChildren", "组图的显式目标配方未选择实际来源；绑定已验证并消费，未执行图。"))
                    { PackageIdentity = binding.PackageIdentity });
                return;
            }
            // Only a graph without active target inputs owns the whole binding scope.
            if (!hasTargetInput)
                selected.UnionWith(SelectGroupLayers(request, state, scope, new(true, true, true, true, SceneCaptureRegion.FillAndStroke),
                    GraphInputSource.TargetColor).SelectMany(layer => layer.Sources));
            var chosen = state.Layers.Where(layer => layer.Sources.Overlaps(selected)).OrderBy(layer => layer.Order).ToArray();
            foreach (var layer in chosen) if (!layer.Sources.IsSubsetOf(selected)) throw PartialFusion();
            if (chosen.Length == 0) throw new PreparedFrameException("GroupCompositionNoSelectedChildren", "非空组绑定没有可选择的实际来源层。");
            state.ScopeBudget?.Result();
            var result = program.Graph.ExecuteWeighted(context, inputs, state.Resources, binding.Binding.Weight, Original, request.CancellationToken);
            SkiaGraphSurface Original()
            {
                if (captures.Count == 1 && captures.First().Key.Item1 == GraphInputSource.TargetColor)
                    return captures.First().Value;
                var combined = ComposeClosedLayers(request, state, chosen);
                temporary.Add((combined, combined.Color));
                return combined.Color;
            }
            if (!result.Diagnostics.IsEmpty)
            {
                diagnostics.AddRange(result.Diagnostics.Select(diagnostic => new RenderImageEffectDiagnostic(binding.InstanceId, binding.ArtifactHash,
                    binding.Binding.Graph, diagnostic.InputId, diagnostic.Reason)));
                result.Dispose();
                return; // Preserve exact input identities, ordering, closed E and chain state.
            }
            state.Own(result);
            for (int index = temporary.Count - 1; index >= 0; index--)
            {
                var (owner, surface) = temporary[index];
                if (ReferenceEquals(result.Output, surface) || ReferenceEquals(result.Coverage, surface))
                    state.Own(owner);
                else
                    owner.Dispose();
                temporary.RemoveAt(index);
            }

            bool continuation = chosen.Length == 1 && chosen[0].ChainTarget == scope && !chosen[0].History.IsEmpty;
            var priorHistory = chosen.SelectMany(layer => layer.History).Distinct().ToArray();
            ImageCompositionPayload? inherited;
            ImmutableArray<ImageGraphResult> history;
            if (continuation)
            {
                inherited = chosen[0].InheritedPayload;
                history = chosen[0].History.Where(IsReplacementResult).Append(result).ToImmutableArray();
            }
            else
            {
                // A wider capture closes independent branches, but a branch belonging to
                // this same target contributes only its persistent floor to the new chain.
                List<ImageCompositionPayload> floors = [];
                try
                {
                    inherited = state.Own(ComposeClosedLayers(request, state, chosen, payloadForLayer: layer =>
                    {
                        if (layer.ChainTarget != scope || layer.History.IsEmpty) return layer.ClosedPayload!;
                        var floor = _compositionProgram.CapturePersistentFloor(layer.History, layer.InheritedPayload,
                            state.Resources, request.CancellationToken);
                        floors.Add(floor);
                        return floor;
                    }));
                }
                finally { for (int index = floors.Count - 1; index >= 0; index--) floors[index].Dispose(); }
                history = [result];
            }
            GroupCompositionBudget.Layers(history.Length);
            ImageCompositionPayload closed;
            if (inherited is null)
            {
                closed = state.Own(_compositionProgram.CaptureCompositionPayload(history, state.Resources, cancellationToken: request.CancellationToken));
            }
            else
            {
                using var own = _compositionProgram.CaptureCompositionPayload(history, state.Resources, cancellationToken: request.CancellationToken);
                closed = state.Own(_compositionProgram.InheritCompositionErasure(own, inherited, state.Resources, request.CancellationToken));
            }
            // A bypass returned before this point. Successful writes invalidate every
            // touched complete range; subsequent reads cannot reuse pre-graph C/E.
            var invalidated = InvalidateExactLayerRanges(state, chosen);
            state.Layers.RemoveAll(layer => chosen.Contains(layer));
            state.Layers.Add(new(chosen.Max(layer => layer.Order), selected.ToImmutableHashSet(), closed.Color, history, program.Graph, new(binding))
                { ClosedPayload = closed, ChainTarget = scope, InheritedPayload = inherited });
            state.SetLayerBudget(state.Layers.Count);
            state.Changed = true;
            foreach (var range in invalidated)
                if (!IsPayloadReferenced(state, range.Payload)) state.Release(range.Payload);
            foreach (var layer in chosen)
            {
                if (layer.ClosedPayload is { } oldClosed && !IsPayloadReferenced(state, oldClosed))
                    state.Release(oldClosed);
                if (layer.InheritedPayload is { } oldInherited && !IsPayloadReferenced(state, oldInherited))
                    state.Release(oldInherited);
            }
            foreach (var prior in priorHistory)
                if (!state.Layers.Any(layer => layer.History.Contains(prior)))
                    state.Release(prior);
        }
        finally
        {
            for (int index = temporary.Count - 1; index >= 0; index--) temporary[index].Owner.Dispose();
        }

        SkiaGraphSurface? Background(GraphInputSource source)
        {
            if (!backgrounds.TryGetValue(source, out var surface))
            {
                surface = CaptureSceneBackground(request, source, state.Bounds, program.Graph.Plan.Budget, state.Resources);
                backgrounds.Add(source, surface); if (surface is not null) temporary.Add((surface, surface));
            }
            return surface;
        }
    }
}
