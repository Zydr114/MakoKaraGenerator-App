using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

/// <summary>同一曝光中已固定的整帧计划。没有效果的场景仍保留每个独立的背景和歌词时刻。</summary>
public readonly record struct PreparedShutterSample(ShutterSample Sample, PreparedRenderFrame? Frame);

/// <summary>独立子采样的不可变闭包。仅在准备阶段调用作者；绘制阶段不再接触求值器。</summary>
public sealed class PreparedShutterExposure
{
    private readonly ProjectSnapshot _snapshot;
    private readonly long _timeUs;
    private readonly RenderTarget _target;
    private readonly bool _transparent;
    private readonly PreparedRenderFrame? _center;

    private PreparedShutterExposure(RenderRequest request, ImmutableArray<PreparedShutterSample> samples)
    {
        _snapshot = request.Project;
        _timeUs = request.TimeUs;
        _target = request.ResolveTarget();
        _transparent = request.TransparentBackground;
        _center = request.PreparedFrame;
        Samples = samples;
    }

    /// <summary>按实际歌曲时间升序排列，所有权重相加为一。</summary>
    public ImmutableArray<PreparedShutterSample> Samples { get; }

    /// <summary>静态排版试样不随时间曝光。关闭、零角度与单样本沿用原单帧路径。</summary>
    public static bool Required(RenderRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (request.Project.Composition.MotionBlur is not { IsValid: true } settings)
            throw new PreparedFrameException("InvalidMotionBlur", "工程快门参数无效。");
        return request.LayoutLineId is null && settings.Enabled && settings.SampleCount > 1 && settings.ShutterAngle > 0;
    }

    private static ImmutableArray<ShutterSample> Times(RenderRequest request, ImmutableArray<long> cuts)
    {
        var composition = request.Project.Composition;
        return ShutterSampling.Uniform(request.TimeUs, composition.FrameRate, composition.OutputDurationUs, cuts,
            composition.MotionBlur.ShutterAngle, composition.MotionBlur.SampleCount);
    }

    /// <summary>纯场景可直接形成快门。已启用效果的工程不能从单张准备帧伪造其余时刻。</summary>
    public static RenderRequest ResolveForDrawing(RenderRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        request.CancellationToken.ThrowIfCancellationRequested();
        if (request.Exposure is not null || !Required(request)) return request;
        if (request.PreparedFrame is not null || ProjectRuntimeEffectInputs.Fingerprint(request.Project) is not null)
            throw new PreparedFrameException("MissingShutterSamples", "效果工程需要求值器预先准备曝光中的每个真实时刻。");
        return request with { Exposure = new(request, [.. Times(request, []).Select(static time => new PreparedShutterSample(time, null))]) };
    }

    /// <summary>在同一会话中串行准备一次曝光；仅检查或量测额外需要中心帧，且中心不会重复采样。</summary>
    public static async ValueTask<RenderRequest> PrepareAsync(RenderRequest request, IEvaluatedFrameSource? source, bool includeCenter = false)
    {
        ArgumentNullException.ThrowIfNull(request);
        var token = request.CancellationToken;
        token.ThrowIfCancellationRequested();
        if (source is null) return ResolveForDrawing(request);
        var target = request.ResolveTarget();
        var mode = request.TransparentBackground ? OutputMode.Transparent : OutputMode.Opaque;
        if (!Required(request))
            return request with { Exposure = null, PreparedFrame = await source.PrepareAsync(request.TimeUs, mode, target, token).ConfigureAwait(false) };

        using var scope = source.BeginExposure();
        var times = Times(request, source.CutTimesUs);
        var samples = ImmutableArray.CreateBuilder<PreparedShutterSample>(times.Length);
        var budget = new ExposureBudget();
        PreparedRenderFrame? center = null;
        foreach (var time in times)
        {
            var prepared = await At(time.TimeUs).ConfigureAwait(false);
            if (time.TimeUs == request.TimeUs) center = prepared;
            samples.Add(new(time, prepared));
        }
        if (center is null && (includeCenter || request.Inspect)) center = await At(request.TimeUs).ConfigureAwait(false);
        token.ThrowIfCancellationRequested();
        var result = request with { PreparedFrame = center };
        return result with { Exposure = new(result, samples.MoveToImmutable()) };

        async ValueTask<PreparedRenderFrame> At(long timeUs)
        {
            token.ThrowIfCancellationRequested();
            var frame = await source.PrepareAsync(timeUs, mode, target, token).ConfigureAwait(false);
            PreparedRenderFrame.ValidateRequest(request with { TimeUs = timeUs, PreparedFrame = frame, Exposure = null });
            budget.Charge(frame);
            return frame;
        }
    }

    internal void Validate(RenderRequest request)
    {
        if (!ReferenceEquals(request.Project, _snapshot) || request.TimeUs != _timeUs || request.ResolveTarget() != _target
            || request.TransparentBackground != _transparent || !ReferenceEquals(request.PreparedFrame, _center) || !Required(request))
            throw new PreparedFrameException("PreparedInputsMismatch", "快门准备帧不属于此次快照、时刻、密度或输出模式。");
    }

    private sealed class ExposureBudget
    {
        private long _drawItems, _bytes, _alive, _births, _trailNodes;
        private int _limit = int.MaxValue;

        internal void Charge(PreparedRenderFrame frame)
        {
            _limit = Math.Min(_limit, frame.VisualBudget.DrawItemLimit);
            foreach (var batch in frame.OverlayBatches)
            {
                _drawItems += batch.ItemCount;
                _bytes += OverlayMemoryCost.Estimate(batch);
            }
            foreach (var replacement in frame.Replacements)
            {
                _drawItems += replacement.Mesh.Vertices.Length;
                _bytes += ReplacementGeometry.Cost(replacement.Mesh, replacement.DrawUnits.Length);
            }
            if (_drawItems > _limit)
                throw new PreparedFrameException("VisualOutputBudgetExceeded", "快门内图元合计超过单帧绘制预算。");
            foreach (var snapshot in frame.V2ParticleSnapshots)
            {
                _births += snapshot.Births.Births.Length;
                _alive += snapshot.Alive.Length;
                _bytes += 256L * snapshot.Births.Births.Length + 96L * snapshot.Alive.Length;
                foreach (var trail in snapshot.Trails)
                {
                    _trailNodes += trail.Samples.Length;
                    _bytes += 48L * trail.Samples.Length;
                }
            }
            if (_bytes > ParticleLimits.MaximumFrameBytes || _trailNodes > ParticleLimits.MaximumTrailNodes
                || _births > ParticleLimits.MaximumBirths || _alive > ParticleLimits.MaximumAlive)
                throw new PreparedFrameException("ShutterFrameBudgetExceeded", "曝光内图元或粒子合计超过单帧预算。");
        }
    }
}
