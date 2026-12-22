using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    /// <summary>
    /// 当对象内存在多个非空辉光成员（如行剩余辉光与声明 IncludeGlow=true 的词元图）时，
    /// 先以完整共享轮廓捕获整行辉光，再按各成员未扣除内部的发光强度做顺序无关的逐像素归属拆分，
    /// 保证词元恒等图或权重趋近于 0 时与未拆分整行辉光像素等价，且邻字入退图时不改变已活跃词元的辉光归属。
    /// </summary>
    private SharedGlowPartition? CreateSharedGlowPartition(RenderRequest request, ObjectRenderPlan plan,
        ImageObjectState state, SceneColorPart part)
    {
        if (plan.Target is not ImageEffectTarget.Line || !plan.HasGlow) return null;
        var steps = plan.Parts.Where(step => step.Part == part && step.Kind != ObjectPartKind.KnownEmpty)
            .OrderBy(step => step.Order).ToArray();
        return steps.Length >= 2 ? new(this, request, plan, state, part, steps) : null;
    }

    private sealed class SharedGlowPartition(SkiaRenderPipeline pipeline, RenderRequest request, ObjectRenderPlan plan,
        ImageObjectState state, SceneColorPart part, ObjectPartStep[] steps) : IDisposable
    {
        private GraphRect _lineBounds;
        private SceneColorPartResult? _whole;
        private SkiaGraphSurface? _winner;
        private bool _initialized;
        private bool _wholeEmpty;
        private int _nextIndex;

        internal SceneColorPartResult Take(ObjectPartStep step, GraphRect captureBounds, CaptureDrawProbe? probe)
        {
            int index = _nextIndex++;
            if (index >= steps.Length || !ReferenceEquals(steps[index], step))
                throw new PreparedFrameException("SceneGlowPartitionOrderMismatch", "共享辉光拆分成员顺序与对象计划不一致。");
            EnsureInitialized();
            if (_wholeEmpty)
            {
                var empty = pipeline.RasterSceneSurface(request, pipeline.EmptySurfaceBounds(request, plan.WorkBounds),
                    state.Budget, ShaderSurfaceKind.Color, state.Resources, "PartitionSharedGlowEmpty", static (_, _, _) => { });
                var emptyResult = new SceneColorPartResult(request, CaptureTarget(step.Member), part, empty, _whole!.CommonOpacity, _whole.OpacityByte);
                if (index == steps.Length - 1) Dispose();
                return emptyResult;
            }

            var extracted = Extract(_whole!.Surface, _winner!, captureBounds, index, isFallback: index == 0);
            if (probe is not null) probe.Drew = true;
            var result = new SceneColorPartResult(request, CaptureTarget(step.Member), part, extracted, _whole.CommonOpacity, _whole.OpacityByte);
            if (index == steps.Length - 1) Dispose();
            return result;
        }

        private void EnsureInitialized()
        {
            if (_initialized) return;
            _initialized = true;
            _lineBounds = pipeline.MemberOriginalCaptureBounds(request, plan, plan.Target, state.Resources);
            var wholeProbe = pipeline._graphPixelChecks ? null : new CaptureDrawProbe();
            _whole = pipeline.CaptureColorPart(request, CaptureTarget(plan.Target), part, _lineBounds, state.Budget, state.Resources,
                excludedTokens: null, probe: wholeProbe);
            _wholeEmpty = wholeProbe is null
                ? pipeline.IsEmptyOriginalSurface(_whole.Surface, request.CancellationToken)
                : !wholeProbe.Drew;
            if (_wholeEmpty) return;

            for (int i = 0; i < steps.Length; i++)
            {
                var memberBounds = steps[i].Member == plan.Target
                    ? _lineBounds
                    : pipeline.MemberOriginalCaptureBounds(request, plan, steps[i].Member, state.Resources);
                using var emission = pipeline.CaptureColorPart(request, CaptureTarget(steps[i].Member),
                    part, memberBounds, state.Budget, state.Resources,
                    steps[i].GlowExclusions ?? (steps[i].Member == plan.Target ? plan.ExcludedTokens : null),
                    steps[i].Sung, range: steps[i].Range, glowEmissionOnly: true);
                var nextWinner = _winner is null
                    ? Seed(emission.Surface, i)
                    : Choose(_winner, emission.Surface, i);
                _winner?.Dispose();
                _winner = nextWinner;
            }
        }

        private SkiaGraphSurface Seed(SkiaGraphSurface member, int index)
        {
            using var borrowed = state.Resources.BorrowInputs([member]);
            using var shader = pipeline._glowPartitionProgram.Value.CreateSeedShader(member, index, pipeline._device, request.CancellationToken);
            return DrawBounds(_lineBounds, shader, "PartitionGlowSeed");
        }

        private SkiaGraphSurface Choose(SkiaGraphSurface best, SkiaGraphSurface member, int index)
        {
            using var borrowed = state.Resources.BorrowInputs([best, member]);
            using var shader = pipeline._glowPartitionProgram.Value.CreateChooseShader(best, member, index, pipeline._device, request.CancellationToken);
            return DrawBounds(_lineBounds, shader, "PartitionGlowChoose");
        }

        private SkiaGraphSurface Extract(SkiaGraphSurface whole, SkiaGraphSurface winner, GraphRect bounds, int index, bool isFallback)
        {
            using var borrowed = state.Resources.BorrowInputs([whole, winner]);
            using var shader = pipeline._glowPartitionProgram.Value.CreateExtractShader(whole, winner, index, isFallback, pipeline._device, request.CancellationToken);
            return DrawBounds(bounds, shader, "PartitionGlowExtract");
        }

        private SkiaGraphSurface DrawBounds(GraphRect bounds, SKShader shader, string operation)
            => pipeline.RasterSceneSurface(request, bounds, state.Budget, ShaderSurfaceKind.Color, state.Resources, operation,
                (canvas, _, _) =>
                {
                    using var paint = new SKPaint { Shader = shader, BlendMode = SKBlendMode.Src, IsAntialias = false };
                    canvas.DrawRect(new SKRect((float)bounds.Left, (float)bounds.Top, (float)bounds.Right, (float)bounds.Bottom), paint);
                });

        public void Dispose()
        {
            _winner?.Dispose(); _winner = null;
            _whole?.Dispose(); _whole = null;
        }
    }
}
