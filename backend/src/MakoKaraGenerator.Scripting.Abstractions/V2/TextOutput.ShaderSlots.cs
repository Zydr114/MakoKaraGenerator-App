using System.Runtime.ExceptionServices;

namespace MakoKaraGenerator.Scripting.V2;

public sealed partial class TextOutput
{
    /// <summary>按固定参数追加独立图阶段。后续 Set 和 SetGraphWeight 只更新本次绑定。</summary>
    public ShaderBindingHandle AppendGraph(TextTarget target, GraphResource graph, double weight = 1)
    {
        try
        {
            ValidateResource(target, graph);
            var value = new GraphBindingValue(graph.Handle, graph.Parameters, GraphUniformValues.Empty, GraphTransformValues.Empty);
            return new(this, target, graph, AppendGraph(target, value, weight), default);
        }
        catch (Exception error) { _graphFailure ??= ExceptionDispatchInfo.Capture(error); throw; }
    }

    /// <summary>定位已安装的包材质，不替换外观。若尚未安装，可用 SetFill 或 SetStrokes 安装 material.Value。</summary>
    public ShaderBindingHandle BindMaterial(TextTarget target, MaterialSlot slot, MaterialResource material)
    {
        try
        {
            ValidateResource(target, material);
            RequireStyle(target, CapabilityNames.MaterialUniform);
            if (!Enum.IsDefined(slot)) throw new EffectOutputException("InvalidMaterialSlot", "未声明的材质部位。");
            return new(this, target, material, null, slot);
        }
        catch (Exception error) { _graphFailure ??= ExceptionDispatchInfo.Capture(error); throw; }
    }

    /// <summary>更新本次类型化图绑定的节点链权重。</summary>
    public void SetGraphWeight(ShaderBindingHandle binding, double weight)
        => SetGraphWeight(binding?.Graph!, weight);

    private void ValidateResource(TextTarget target, ShaderResource resource)
    {
        Require(target, CapabilityNames.GraphParamsDynamic);
        if (resource is null || !ReferenceEquals(resource.Owner, _resources))
            throw new EffectOutputException("ShaderResourceMismatch", "资源须在当前实例的 Declare 阶段取得。");
    }

    internal void SetShaderParameter(ShaderBindingHandle binding, ShaderSlot slot, Func<UniformValue> create)
    {
        try
        {
            ValidateResource(binding.Target, binding.Resource);
            if (slot is null || !ReferenceEquals(slot.Resource, binding.Resource))
                throw new EffectOutputException("ShaderSlotOwnerMismatch", "参数槽须由当前绑定使用的同一声明资源取得。");
            var value = create();
            if (value.Image is { } image && !_resources.Contains(image))
                throw new EffectOutputException("InvalidImageResource", "纹理槽图片须属于当前实例的同一包修订。");
            if (binding.Graph is { } graph)
            {
                var current = _stages[(graph.Target, graph.Stage)];
                var previous = current.Value;
                var updated = new GraphBindingValue(previous.Graph, previous.Parameters,
                    previous.Uniforms.Set(slot.NodeId, slot.Name, value), previous.Transforms);
                WriteGraph(graph.Target, updated, current.Stage, current.Weight);
            }
            else
                SetMaterialUniform(binding.Target, binding.Slot, ((MaterialResource)binding.Resource).Handle, slot.NodeId, slot.Name, value);
        }
        catch (Exception error) { _graphFailure ??= ExceptionDispatchInfo.Capture(error); throw; }
    }
}

/// <summary>单次 Evaluate 内的图或材质绑定，Set 采用类型化参数槽，同一槽最后一次写入生效。</summary>
public sealed class ShaderBindingHandle
{
    private readonly TextOutput _owner;
    internal TextTarget Target { get; }
    internal ShaderResource Resource { get; }
    internal GraphBindingHandle? Graph { get; }
    internal MaterialSlot Slot { get; }

    internal ShaderBindingHandle(TextOutput owner, TextTarget target, ShaderResource resource, GraphBindingHandle? graph, MaterialSlot slot)
    {
        _owner = owner; Target = target; Resource = resource; Graph = graph; Slot = slot;
    }

    /// <summary>写入单分量数值。</summary>
    public void Set(FloatSlot slot, double value)
        => _owner.SetShaderParameter(this, slot, () => UniformValue.Float(value));
    /// <summary>写入二分量向量。</summary>
    public void Set(Float2Slot slot, Vector2 value) => Set(slot, value.X, value.Y);
    /// <summary>写入二分量数值。</summary>
    public void Set(Float2Slot slot, double x, double y)
        => _owner.SetShaderParameter(this, slot, () => UniformValue.Float2(x, y));
    /// <summary>写入三分量数值。</summary>
    public void Set(Float3Slot slot, double x, double y, double z)
        => _owner.SetShaderParameter(this, slot, () => UniformValue.Float3(x, y, z));
    /// <summary>写入四分量数值。</summary>
    public void Set(Float4Slot slot, double x, double y, double z, double w)
        => _owner.SetShaderParameter(this, slot, () => UniformValue.Float4(x, y, z, w));
    /// <summary>写入直乘 sRGB 颜色。</summary>
    public void Set(ColorSlot slot, ColorRgba value)
        => _owner.SetShaderParameter(this, slot, () => UniformValue.Color(value));
    /// <summary>将该着色器的一个包图片子输入改为同修订的另一图片。</summary>
    public void Set(TextureSlot slot, ImageHandle image)
        => _owner.SetShaderParameter(this, slot, () => UniformValue.Texture(image));
}
