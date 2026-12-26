using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed class SkiaImageEffectsFactory(ISceneImageCapture capture, Action<RenderRequest> validateRequest)
{
    internal SkiaGraphSurface CompositeSceneImageEffectChain(RenderRequest request, IReadOnlyList<SceneImageEffectResult> results,
        SceneImageGraphProgram lastProgram, SkiaGraphSurface below, ImageSurfaceBudgetSession session,
        ImageSurfaceBudgetFrame? surfaceBudget, double opacity)
    {
        request.CancellationToken.ThrowIfCancellationRequested();
        if (results.Count == 0 || results.Any(result => result is null)) throw new PreparedFrameException("ImageEffectChainEmpty", "合成需要本帧完整实例链。");
        var owner = results[^1].Binding;
        try
        {
            validateRequest(request);
            if (request.PreparedFrame is not { } prepared || !prepared.ImageEffects.Where(binding => binding.Binding.Target == owner.Binding.Target)
                .SequenceEqual(results.Select(result => result.Binding)))
                throw new PreparedFrameException("ImageEffectChainBindingMismatch", "合成链必须按本帧实际顺序包含该目标所有实例。");
            if (owner.Binding.Graph != lastProgram.Handle)
                throw new PreparedFrameException("ImageEffectResourceMismatch", "最后图不是绑定的固定修订和导出。");
            using var ownFrame = surfaceBudget is null ? session.BeginFrame() : null;
            return lastProgram.Graph.CompositeChain(results.Select(result => result.GraphResult).ToArray(), below,
                surfaceBudget ?? ownFrame!, opacity, request.CancellationToken);
        }
        catch (OperationCanceledException) { throw; }
        catch (Exception exception)
        {
            string code = exception switch { PreparedFrameException error => error.Code, ImageGraphException error => error.Code,
                ImageSurfaceBudgetException error => error.Code, _ => "SceneImageEffectCompositeFailed" };
            throw new EffectFailureException(owner.InstanceId, owner.ArtifactHash, "CompositeImageGraph", request.TimeUs, code, exception, owner.PackageIdentity);
        }
    }

    internal SceneImageEffectResult ExecuteSceneImageEffect(RenderRequest request, PreparedImageEffectBinding binding,
        SceneImageGraphProgram program, IReadOnlyDictionary<string, SkiaGraphInput> externalInputs, SkiaGraphSurface? previousTarget,
        ImageSurfaceBudgetFrame resources, SkiaBackgroundFrameController backgrounds)
    {
        ImageSurfaceReservations? externalReservations = null;
        List<SkiaGraphSurface> captures = []; bool transferred = false;
        try
        {
            request.CancellationToken.ThrowIfCancellationRequested(); validateRequest(request);
            if (request.PreparedFrame is not { } prepared || !prepared.ImageEffects.Contains(binding))
                throw new PreparedFrameException("ImageEffectBindingUnavailable", "执行请求必须属于本帧实际脚本输出。");
            if (binding.Binding.Graph != program.Handle)
                throw new PreparedFrameException("ImageEffectResourceMismatch", "执行程序不是绑定的固定包修订和图导出。");
            var target = binding.Binding.Target switch
            {
                ImageEffectTarget.Line line => (SceneCaptureTarget)new SceneCaptureTarget.Line(line.Target),
                ImageEffectTarget.Token token => new SceneCaptureTarget.Token(token.Target),
                ImageEffectTarget.Mark mark => new SceneCaptureTarget.Mark(mark.Target),
                ImageEffectTarget.Group => throw GroupImageEffectUnsupported(),
                _ => throw new PreparedFrameException("InvalidPreparedImageEffectTarget", "不支持的图目标。"),
            };
            var actual = request.ResolveTarget(); var composition = request.Project.Composition;
            double dx = actual.ScaleXOf(composition), dy = actual.ScaleYOf(composition);
            var context = new ImageGraphFrameContext(request.TimeUs, composition.CanvasWidth, composition.CanvasHeight, program.Bounds,
                dx, dy, binding.Binding.Parameters, request.TransparentBackground)
                { Uniforms = binding.Binding.Uniforms, Transforms = binding.Binding.Transforms };
            if (capture is SkiaRenderPipeline pipeline)
                context = pipeline.BindObjectCoordinates(request, context, program.Graph.Plan, target, binding.InstanceId);
            program.Graph.ValidateFrameBindings(context, request.CancellationToken);
            var declarations = program.Graph.ActiveInputs(context, () => backgrounds.BackgroundMediaAvailable(request), externalInputs);
            if (previousTarget is not null && program.HasPerInputRecipes && declarations.Any(input =>
                (input.ChoiceParameter is { } parameter ? input.Choices[binding.Binding.Parameters.GetEnum(parameter)] : input.Source) == GraphInputSource.TargetColor))
                throw new PreparedFrameException("ImageEffectCaptureReassemblyPending", "逐输入配方须从真实部件重新组装，不能将上一张整体产物替代全部输入；混合配方协调器尚未接入。");
            bool usesPrevious = previousTarget is not null && declarations.Any(input =>
                (input.ChoiceParameter is { } parameter ? input.Choices[binding.Binding.Parameters.GetEnum(parameter)] : input.Source) == GraphInputSource.TargetColor);
            externalReservations = resources.BorrowInputs(declarations
                .Where(input => externalInputs.ContainsKey(input.Id)).Select(input => externalInputs[input.Id].Surface)
                .Concat(usesPrevious ? [previousTarget!] : []));
            foreach (string id in externalInputs.Keys)
            {
                var declaration = program.Graph.Plan.Definition.Inputs.SingleOrDefault(input => input.Id == id)
                    ?? throw new PreparedFrameException("GraphInputUnknown", "外部图输入未声明：" + id);
                GraphInputSource source = declaration.ChoiceParameter is { } choice
                    ? declaration.Choices[binding.Binding.Parameters.GetEnum(choice)] : declaration.Source;
                if (SceneCaptureChannels.IsSupported(source))
                    throw new PreparedFrameException("CaptureInputOverrideForbidden", "真实目标捕获输入不能由外部图片覆盖：" + id);
                if (source is GraphInputSource.AudioSpectrum or GraphInputSource.AudioSpectrogram)
                    throw new PreparedFrameException("AudioInputOverrideForbidden", "主音轨频谱只能由宿主提供：" + id);
            }
            Dictionary<string, SkiaGraphInput> inputs = new(StringComparer.Ordinal);
            Dictionary<GraphInputSource, SkiaGraphSurface?> reused = [];
            Dictionary<(GraphInputSource Source, SceneCaptureRecipe Recipe), SkiaGraphSurface> reusedCaptures = [];
            HashSet<nint> handles = []; long bytes = 0;
            foreach (var declaration in declarations)
            {
                GraphInputSource source = declaration.ChoiceParameter is { } choice
                    ? declaration.Choices[binding.Binding.Parameters.GetEnum(choice)] : declaration.Source;
                if (SceneCaptureChannels.IsSupported(source)) continue;
                if (externalInputs.TryGetValue(declaration.Id, out var external))
                { inputs.Add(declaration.Id, external); Charge(external.Surface); continue; }
                if (source is GraphInputSource.BackgroundMedia or GraphInputSource.BackgroundColor)
                {
                    // 必需背景媒体缺失时留空，由唯一图执行器旁路并报告；可选的以工程底色代替。
                    if (SkiaBackgroundFrameController.BackgroundInput(declaration, source, Background) is not { } background) continue;
                    inputs.Add(declaration.Id, background); Charge(background.Surface);
                }
            }
            foreach (var declaration in declarations)
            {
                request.CancellationToken.ThrowIfCancellationRequested();
                GraphInputSource source = declaration.ChoiceParameter is { } choice
                    ? declaration.Choices[binding.Binding.Parameters.GetEnum(choice)] : declaration.Source;
                if (!SceneCaptureChannels.IsSupported(source)) continue;
                var recipe = program.GetInputRecipe(declaration.Id);
                if (!reusedCaptures.TryGetValue((source, recipe), out var surface))
                {
                    if (source == GraphInputSource.TargetColor && previousTarget is not null) surface = previousTarget;
                    else
                    {
                        double width = Math.Ceiling(program.Bounds.Right * dx) - Math.Floor(program.Bounds.Left * dx);
                        double height = Math.Ceiling(program.Bounds.Bottom * dy) - Math.Floor(program.Bounds.Top * dy);
                        CheckBudget(handles.Count + 1, bytes + width * height * (source == GraphInputSource.TargetColor ? 8 : 4));
                        surface = capture.CaptureSceneTarget(request, target, recipe, source, program.Bounds, program.Graph.Plan.Budget, resources);
                        captures.Add(surface);
                    }
                    Charge(surface); reusedCaptures.Add((source, recipe), surface);
                }
                inputs.Add(declaration.Id, new(surface, source));
            }
            var result = program.Graph.ExecuteWeighted(context, inputs, resources, binding.Binding.Weight, Original, request.CancellationToken);
            SkiaGraphSurface Original()
            {
                if (previousTarget is not null) return previousTarget;
                var colors = reusedCaptures.Where(pair => pair.Key.Item1 == GraphInputSource.TargetColor).Select(pair => pair.Value).ToArray();
                if (colors.Length == 1) return colors[0];
                var source = capture.CaptureSceneTarget(request, target, new(true, true, true, false, SceneCaptureRegion.FillAndStroke),
                    GraphInputSource.TargetColor, program.Bounds, program.Graph.Plan.Budget, resources);
                captures.Add(source);
                return source;
            }
            transferred = true; return new(binding, result, [.. captures]);
            SkiaGraphSurface? Background(GraphInputSource kind)
            {
                if (!reused.TryGetValue(kind, out var background))
                {
                    background = capture.CaptureSceneBackground(request, kind, program.Bounds, program.Graph.Plan.Budget, resources);
                    reused.Add(kind, background); if (background is not null) captures.Add(background);
                }
                return background;
            }
            void Charge(SkiaGraphSurface surface)
            {
                if (!handles.Add(surface.Image.Handle)) return;
                bytes = checked(bytes + (long)surface.Image.Width * surface.Image.Height * surface.Image.Info.BytesPerPixel); CheckBudget(handles.Count, bytes);
            }
            void CheckBudget(int count, double requestedBytes)
            {
                if (!double.IsFinite(requestedBytes) || count > program.Graph.Plan.Budget.MaximumSurfaces || requestedBytes > program.Graph.Plan.Budget.MaximumBytes)
                    throw new PreparedFrameException("SceneImageInputBudgetExceeded", "活跃图输入超出明确表面／字节预算，分配前拒绝。");
            }
        }
        catch (OperationCanceledException) { throw; }
        catch (EffectFailureException) { throw; }
        catch (Exception error)
        {
            string code = error switch { PreparedFrameException frame => frame.Code, ImageGraphException graph => graph.Code,
                ShaderProgramException shader => shader.Code, ImageSurfaceBudgetException resource => resource.Code,
                EffectOutputException output => output.Code, _ => "SceneImageGraphExecutionFailed" };
            throw new EffectFailureException(binding.InstanceId, binding.ArtifactHash, "ExecuteImageGraph", request.TimeUs, code, error, binding.PackageIdentity);
        }
        finally { externalReservations?.Dispose(); if (!transferred) foreach (var capture in captures) capture.Dispose(); }
    }

    private static PreparedFrameException GroupImageEffectUnsupported() => new("GroupImageEffectUnsupported",
        "R3 Core 当前不执行父组图像效果；请将组图绑定留到 R3.1 父级合成阶段。");
}

internal interface ISceneImageCapture
{
    SkiaGraphSurface CaptureSceneTarget(RenderRequest request, SceneCaptureTarget target, SceneCaptureRecipe recipe,
        GraphInputSource source, GraphRect bounds, GraphExecutionBudget budget, ImageSurfaceBudgetFrame? surfaceBudget);

    SkiaGraphSurface? CaptureSceneBackground(RenderRequest request, GraphInputSource source, GraphRect bounds,
        GraphExecutionBudget budget, ImageSurfaceBudgetFrame? surfaceBudget);
}
