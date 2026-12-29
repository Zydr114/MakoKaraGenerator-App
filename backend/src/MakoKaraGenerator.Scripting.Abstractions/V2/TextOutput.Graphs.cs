using System.Runtime.ExceptionServices;

namespace MakoKaraGenerator.Scripting.V2;

public sealed partial class TextOutput
{
    private const string ImageGraphCapability = CapabilityNames.ImageGraph;
    private const string GroupImageGraphCapability = CapabilityNames.ImageGraphGroup;
    private readonly GraphBindingBudget _graphBudget = new(GraphBindingBudget.Scope.Evaluation);
    private ExceptionDispatchInfo? _graphFailure;
    private readonly Dictionary<(TextTarget Target, int Stage), TextWrite.GraphBinding> _stages = [];
    private int _nextStage;
    internal CancellationToken GraphCancellation { private get; init; }

    /// <summary>整体替换真实字族、整行、提示标记或授权源组的 ColorOnly 图绑定；不合并上一绑定的覆盖。</summary>
    public void BindGraph(TextTarget target, GraphBindingValue binding)
        => WriteGraph(target, binding, 0, 1);

    /// <summary>在本实例中追加独立图阶段。句柄仅在本次 Evaluate 有效。</summary>
    public GraphBindingHandle AppendGraph(TextTarget target, GraphBindingValue graph, double weight = 1)
    {
        var stage = ++_nextStage;
        WriteGraph(target, graph, stage, weight);
        return new(this, target, stage);
    }

    /// <summary>追加无参数、无覆盖的图。</summary>
    public GraphBindingHandle AppendGraph(TextTarget target, GraphHandle graph, double weight = 1)
        => AppendGraph(target, new GraphBindingValue(graph, ParameterValues.Empty, GraphUniformValues.Empty, GraphTransformValues.Empty), weight);

    /// <summary>精确修改本次调用中返回的图阶段。</summary>
    public void SetGraphWeight(GraphBindingHandle binding, double weight)
        => UpdateWeight(() => binding is not null && ReferenceEquals(binding.Owner, this)
            ? _stages[(binding.Target, binding.Stage)] : throw InvalidHandle(), weight);

    /// <summary>按目标与导出更新唯一绑定。重复绑定须使用 AppendGraph 返回的句柄。</summary>
    public void SetGraphWeight(TextTarget target, GraphHandle graph, double weight)
        => UpdateWeight(() =>
        {
            var matches = _stages.Values.Where(item => item.Target == target && item.Value.Graph == graph).Take(2).ToArray();
            return matches.Length == 1 ? matches[0] : throw InvalidHandle();
        }, weight);

    private static EffectOutputException InvalidHandle()
        => new("InvalidGraphBindingHandle", "图阶段须属于本次求值且可唯一定位。");

    private void UpdateWeight(Func<TextWrite.GraphBinding> resolve, double weight)
    {
        RequireOpen();
        try
        {
            var current = resolve();
            Require(current.Target, CapabilityNames.ImageGraphWeight);
            WriteGraph(current.Target, current.Value, current.Stage, weight);
        }
        catch (Exception error) { _graphFailure = ExceptionDispatchInfo.Capture(error); throw; }
    }

    private void WriteGraph(TextTarget target, GraphBindingValue binding, int stage, double weight)
    {
        RequireOpen();
        try
        {
            ArgumentNullException.ThrowIfNull(target); ArgumentNullException.ThrowIfNull(binding);
            if (target is not (TextTarget.Family or TextTarget.Line or TextTarget.Mark or TextTarget.Group)) throw Unsupported();
            Require(target, ImageGraphCapability);
            if (stage != 0) Require(target, CapabilityNames.ImageGraphWeight);
            if (!double.IsFinite(weight) || weight is < 0 or > 1 || weight > 0 && (float)weight == 0)
                throw new EffectOutputException("InvalidGraphWeight", "图权重须为可表示的有限 [0,1] 值。");
            if (target is TextTarget.Group) Require(target, GroupImageGraphCapability);
            if (target is TextTarget.Family && _tokenGeometry.TryGetValue(target, out var geometry) && !geometry.CanTransformIndependently)
                throw new EffectOutputException(geometry.DiagnosticCode ?? "UnsupportedGlyphPartition", "共享字形不能独立绑定图效果。");
            if (!_resources.Contains(binding.Graph)) throw new EffectOutputException("InvalidGraphResource", "图导出不属于本实例固定包修订。");
            binding.Parameters.ValidateResources(_resources);
            var write = new TextWrite.GraphBinding(target, binding) { Stage = stage, Weight = weight };
            _graphBudget.ChargeGraph(write, GraphCancellation);
            _stages[(target, stage)] = write;
            _writes.Add(write);
        }
        catch (Exception error)
        {
            // Authors may catch a write error. The host must still reject the
            // entire transaction, including any successful writes made earlier.
            _graphFailure = ExceptionDispatchInfo.Capture(error); throw;
        }
    }
    private void RequireGraphTransaction()
    { _graphFailure?.Throw(); _transientStyleFailure?.Throw(); GraphCancellation.ThrowIfCancellationRequested(); }
}

/// <summary>本次 Evaluate 中独立图阶段的临时句柄。</summary>
public sealed class GraphBindingHandle
{
    internal GraphBindingHandle(TextOutput owner, TextTarget target, int stage)
    { Owner = owner; Target = target; Stage = stage; }
    internal TextOutput Owner { get; }
    internal TextTarget Target { get; }
    internal int Stage { get; }
}

public abstract partial record TextWrite
{
    /// <summary>完整图绑定写入；保留被替换值以逐次验证和累计计费。</summary>
    public sealed record GraphBinding : TextWrite
    {
        internal GraphBinding(TextTarget target, GraphBindingValue value) : base(target) { Value = value; }
        /// <summary>本次完整固定图、参数和两类覆盖。</summary>
        public GraphBindingValue Value { get; }
        internal int Stage { get; init; }
        internal double Weight { get; init; } = 1;
    }
}
