using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

public sealed partial class PreparedRenderFrame
{
    /// <summary>按实例和写入顺序固定的临时辉光输出。</summary>
    public ImmutableArray<PreparedTransientGlow> TransientGlows { get; private init; } = [];
    /// <summary>按实例和写入顺序固定的临时阴影输出。</summary>
    public ImmutableArray<PreparedTransientShadow> TransientShadows { get; private init; } = [];

    private ImmutableDictionary<TextTarget, ImmutableArray<PreparedTransientGlow>> GlowsByTarget { get; init; } = ImmutableDictionary<TextTarget, ImmutableArray<PreparedTransientGlow>>.Empty;
    private ImmutableDictionary<TextTarget, ImmutableArray<PreparedTransientShadow>> ShadowsByTarget { get; init; } = ImmutableDictionary<TextTarget, ImmutableArray<PreparedTransientShadow>>.Empty;

    /// <summary>附加经过目标、数值和实例身份验证的临时装饰输出。</summary>
    public PreparedRenderFrame WithTransientStyles(ImmutableArray<PreparedTransientGlow> glows,
        ImmutableArray<PreparedTransientShadow> shadows)
    {
        if (glows.IsDefault || shadows.IsDefault)
            throw new PreparedFrameException("InvalidPreparedTransientStyle", "临时装饰序列必须初始化。");
        if ((long)glows.Length + shadows.Length > GraphBindingBudget.MaximumTransientStyles)
            throw new PreparedFrameException("GraphOutputBudgetExceeded",
                $"准备帧临时装饰总数超限，辉光 {glows.Length}，阴影 {shadows.Length}，合计上限 {GraphBindingBudget.MaximumTransientStyles}。");
        if (glows.IsEmpty && shadows.IsEmpty && TransientGlows.IsEmpty && TransientShadows.IsEmpty) return this;
        HashSet<TokenFamilyTarget>? familyTargets = null;
        HashSet<BaseTokenTarget>? baseTargets = null;
        HashSet<TextMarkTarget>? markTargets = null;
        foreach (var item in glows)
        {
            if (item is null || !item.InstanceId.IsValid || string.IsNullOrWhiteSpace(item.ArtifactHash) || item.Write is null
                || item.Write.Target is not (TextTarget.Family or TextTarget.Base or TextTarget.Mark)
                || !Enum.IsDefined(item.Write.Scope) || item.Write.Scope == GlowScope.Shared && string.IsNullOrWhiteSpace(item.Write.SlotId)
                || !Valid(item.Write.State, item.Write.Weight))
                throw new PreparedFrameException("InvalidPreparedTransientStyle", "临时辉光写入或作者身份无效。");
            ValidateTarget(item.Write.Target);
        }
        foreach (var item in shadows)
        {
            if (item is null || !item.InstanceId.IsValid || string.IsNullOrWhiteSpace(item.ArtifactHash) || item.Write is null
                || item.Write.Target is not (TextTarget.Family or TextTarget.Base or TextTarget.Mark)
                || !Valid(item.Write.State, item.Write.Weight))
                throw new PreparedFrameException("InvalidPreparedTransientStyle", "临时阴影写入或作者身份无效。");
            ValidateTarget(item.Write.Target);
        }
        if (glows.SequenceEqual(TransientGlows) && shadows.SequenceEqual(TransientShadows)) return this;
        var frame = new PreparedRenderFrame(this, OverlayBatches, DiagnosticSnapshot, VisualBudget)
        {
            TransientGlows = glows, TransientShadows = shadows,
            GlowsByTarget = glows.SelectMany((item, index) => Targets(item.Write.Target)
                    .Select(target => (target, item, index)))
                .GroupBy(entry => entry.target)
                .ToImmutableDictionary(group => group.Key, group => ResolveGlows(group.Select(entry => entry.item with { Order = entry.index }))),
            ShadowsByTarget = shadows.Where(item => item.Write.Weight > 0 && item.Spec.IsEnabled)
                .SelectMany(item => Targets(item.Write.Target).Select(target => (target, item)))
                .GroupBy(entry => entry.target)
                .ToImmutableDictionary(group => group.Key, group => group.Select(entry => entry.item).ToImmutableArray()),
        };

        return TextWarps.IsEmpty ? frame : frame.WithTextWarps(TextWarps);

        static bool Valid(TextState state, double weight) => state is TextState.Unsung or TextState.Sung
            && double.IsFinite(weight) && weight is >= 0 and <= 1 && (weight == 0 || (float)weight > 0);

        // 字族写同时进入基础字与注音的序列。后续 Base 写只会替换基础字的同名槽。
        static IEnumerable<TextTarget> Targets(TextTarget target)
        {
            yield return target;
            if (target is TextTarget.Family family)
                yield return new TextTarget.Base(new(family.Value.TokenId, family.Value.BindingId));
        }

        static ImmutableArray<PreparedTransientGlow> ResolveGlows(IEnumerable<PreparedTransientGlow> values)
        {
            HashSet<(EffectInstanceId, string, TextState)> seen = [];
            return [.. values.Reverse().Where(item => item.Write.SlotId is not { } id
                    || seen.Add((item.InstanceId, id, item.Write.State)))
                .Where(item => item.Write.Weight > 0 && (item.Write.CrossFade || item.Spec.IsEnabled)).Reverse()];
        }

        void ValidateTarget(TextTarget target)
        {
            bool exists = target switch
            {
                TextTarget.Family family => (familyTargets ??= [.. HierarchyScene.TokenGeometries.Select(static item => item.WithRuby)]).Contains(family.Value),
                TextTarget.Base basic => (baseTargets ??= [.. HierarchyScene.TokenGeometries.Select(static item => item.BaseOnly)]).Contains(basic.Value),
                TextTarget.Mark mark => (markTargets ??= [.. HierarchyScene.MarkGeometries.Select(static item => item.Target)]).Contains(mark.Value),
                _ => false,
            };
            if (!exists) throw new PreparedFrameException("InvalidPreparedTransientStyleTarget", "临时装饰目标不属于本帧。");
        }
    }

    /// <summary>读取有效辉光。Base 已含继承的字族写入，Family 用于注音。</summary>
    public ImmutableArray<PreparedTransientGlow> GetTransientGlows(TextTarget target)
    {
        ArgumentNullException.ThrowIfNull(target);
        return GlowsByTarget.GetValueOrDefault(target, []);
    }
    /// <summary>读取一个真实文字目标的阴影贡献，保持实例和写入顺序。</summary>
    public ImmutableArray<PreparedTransientShadow> GetTransientShadows(TextTarget target)
    {
        ArgumentNullException.ThrowIfNull(target);
        return ShadowsByTarget.GetValueOrDefault(target, []);
    }

    /// <summary>相对于本态描边外缘的临时装饰采样范围，单位为未缩放的逻辑像素。</summary>
    public double TransientDecorationExtent(TextTarget target, TextState state, bool includeShadow = true)
    {
        double extent = 0;
        foreach (var item in GetTransientGlows(target))
            if (item.Write.State == state && item.Spec.IsEnabled)
                extent = Math.Max(extent, item.Spec.SpreadPx + 3d * item.Spec.BlurRadiusPx);
        if (!includeShadow) return extent;
        foreach (var item in GetTransientShadows(target))
        {
            if (item.Write.State != state) continue;
            var shadow = item.Spec;
            extent = Math.Max(extent, Math.Max(Math.Abs(shadow.OffsetXPx), Math.Abs(shadow.OffsetYPx))
                + shadow.SpreadPx + 3d * shadow.BlurRadiusPx);
        }
        return extent;
    }
}
