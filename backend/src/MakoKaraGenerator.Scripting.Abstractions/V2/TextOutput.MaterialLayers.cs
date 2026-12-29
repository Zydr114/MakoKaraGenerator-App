using System.Runtime.ExceptionServices;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>临时材质层所附着的几何部位。描边从最内侧开始编号，不创建新的描边。</summary>
public enum MaterialPart
{
    /// <summary>填充。</summary>
    Fill,
    /// <summary>最内侧描边。</summary>
    Stroke,
    /// <summary>第二层描边。</summary>
    Stroke2,
    /// <summary>第三层描边。</summary>
    Stroke3,
    /// <summary>第四层描边。</summary>
    Stroke4,
}

/// <summary>线性颜色空间中的部件混合方式。</summary>
public enum BlendMode
{
    /// <summary>正常覆盖。</summary>
    Normal,
    /// <summary>加色，透明度仍按正常覆盖。</summary>
    Add,
    /// <summary>滤色。</summary>
    Screen,
    /// <summary>正片叠底。</summary>
    Multiply,
    /// <summary>叠加。</summary>
    Overlay,
    /// <summary>柔光。</summary>
    SoftLight,
}

public abstract partial record TextWrite
{
    /// <summary>当前实例中一个临时材质层的完整快照。同一层更新不改变首次追加的次序。</summary>
    public sealed record MaterialLayer : TextWrite
    {
        internal MaterialLayer(TextTarget target, int id, TextState state, MaterialPart part, MaterialValue material,
            BlendMode blendMode, double opacity) : base(target)
        {
            Id = id; State = state; Part = part; Material = material; BlendMode = blendMode; Opacity = opacity;
        }

        /// <summary>单次求值内的追加序号。</summary>
        public int Id { get; }
        /// <summary>生效的演唱状态。</summary>
        public TextState State { get; }
        /// <summary>目标几何部件。</summary>
        public MaterialPart Part { get; }
        /// <summary>本帧材质及全部参数覆盖。</summary>
        public MaterialValue Material { get; }
        /// <summary>与下层的混合模式。</summary>
        public BlendMode BlendMode { get; }
        /// <summary>额外的不透明度。</summary>
        public new double Opacity { get; }
    }
}

public sealed partial class TextOutput
{
    private int _nextMaterialLayer;

    /// <summary>按写入顺序向字族、基础字或标记的指定部件追加临时材质，不替换基础样式。</summary>
    public MaterialLayerHandle AddMaterialLayer(TextTarget target, TextState state, MaterialPart part, MaterialValue material,
        BlendMode blendMode = BlendMode.Normal, double opacity = 1)
        => AddLayer(target, state, part, material, null, blendMode, opacity);

    /// <summary>追加具有类型化参数槽的临时包材质层。</summary>
    public MaterialLayerHandle AddMaterialLayer(TextTarget target, TextState state, MaterialPart part, MaterialResource material,
        BlendMode blendMode = BlendMode.Normal, double opacity = 1)
        => AddLayer(target, state, part, material?.Value!, material, blendMode, opacity);

    private MaterialLayerHandle AddLayer(TextTarget target, TextState state, MaterialPart part, MaterialValue material,
        MaterialResource? resource, BlendMode blendMode, double opacity)
    {
        try
        {
            RequireStyle(target, CapabilityNames.MaterialLayerTransient);
            RequireState(state);
            if (!Enum.IsDefined(part)) throw new EffectOutputException("InvalidMaterialPart", "未知的材质部件。");
            ArgumentNullException.ThrowIfNull(material);
            if (resource is not null) ValidateResource(target, resource);
            ValidateMaterial(material);
            var write = new TextWrite.MaterialLayer(target, ++_nextMaterialLayer, state, part, material, blendMode, opacity);
            WriteLayer(write);
            return new(this, write, resource);
        }
        catch (Exception error) { _graphFailure ??= ExceptionDispatchInfo.Capture(error); throw; }
    }

    /// <summary>更新本次求值内指定层的不透明度，范围为 [0,1]。</summary>
    public void SetLayerOpacity(MaterialLayerHandle layer, double opacity)
        => UpdateLayer(layer, opacity: opacity);

    /// <summary>只更新指定层的混合模式。</summary>
    public void SetLayerBlendMode(MaterialLayerHandle layer, BlendMode blendMode)
        => UpdateLayer(layer, blendMode: blendMode);

    /// <summary>更新临时包材质层的一个具名 uniform。</summary>
    public void SetLayerUniform(MaterialLayerHandle layer, string nodeId, string name, UniformValue value)
        => UpdateLayer(layer, nodeId: nodeId, name: name, uniform: () => value);

    internal void SetLayerSlot(MaterialLayerHandle layer, ShaderSlot slot, Func<UniformValue> value)
        => UpdateLayer(layer, slot: slot, uniform: value, typed: true);

    private void UpdateLayer(MaterialLayerHandle layer, double? opacity = null, BlendMode? blendMode = null,
        string? nodeId = null, string? name = null, Func<UniformValue>? uniform = null, ShaderSlot? slot = null, bool typed = false)
    {
        try
        {
            RequireOpen();
            if (layer is null || !ReferenceEquals(layer.Owner, this))
                throw new EffectOutputException("InvalidMaterialLayer", "材质层须属于本实例的本次求值。");
            var current = layer.Current;
            var material = current.Material;
            if (uniform is not null)
            {
                Require(current.Target, CapabilityNames.MaterialUniform);
                if (material is not MaterialValue.PackageMaterial package)
                    throw new EffectOutputException("InvalidMaterialResource", "只有包材质层可以设置 uniform。");
                if (typed)
                {
                    if (slot is null || !ReferenceEquals(slot.Resource, layer.Resource))
                        throw new EffectOutputException("ShaderSlotOwnerMismatch", "参数槽须来自本层的声明资源。");
                    nodeId = slot.NodeId; name = slot.Name;
                }
                if (string.IsNullOrWhiteSpace(nodeId) || string.IsNullOrWhiteSpace(name))
                    throw new EffectOutputException("InvalidMaterialUniformMetadata", "节点与 uniform 名须为明确非空身份。");
                var value = uniform();
                ArgumentNullException.ThrowIfNull(value);
                if (value.Image is { } image && !_resources.Contains(image))
                    throw new EffectOutputException("InvalidImageResource", "纹理槽图片须属于本实例固定包修订。");
                material = package.WithUniform(nodeId, name, value);
            }
            var write = new TextWrite.MaterialLayer(current.Target, current.Id, current.State, current.Part, material,
                blendMode ?? current.BlendMode, opacity ?? current.Opacity);
            WriteLayer(write);
            layer.Current = write;
        }
        catch (Exception error) { _graphFailure ??= ExceptionDispatchInfo.Capture(error); throw; }
    }

    private void WriteLayer(TextWrite.MaterialLayer write)
    {
        if (!Enum.IsDefined(write.BlendMode)) throw new EffectOutputException("InvalidBlendMode", "未知的材质混合模式。");
        ValidateTransientWeight(write.Opacity);
        _graphBudget.ChargeLayer(_frameInstanceId, write, GraphCancellation);
        _writes.Add(write);
    }
}

/// <summary>单次 Evaluate 内稳定的私有层句柄；类型化赋值只影响本层。</summary>
public sealed class MaterialLayerHandle
{
    internal TextOutput Owner { get; }
    internal TextWrite.MaterialLayer Current { get; set; }
    internal MaterialResource? Resource { get; }

    internal MaterialLayerHandle(TextOutput owner, TextWrite.MaterialLayer current, MaterialResource? resource)
    {
        Owner = owner; Current = current; Resource = resource;
    }
    /// <summary>写入单分量数值。</summary>
    public void Set(FloatSlot slot, double value)
        => Owner.SetLayerSlot(this, slot, () => UniformValue.Float(value));
    /// <summary>写入二分量向量。</summary>
    public void Set(Float2Slot slot, Vector2 value) => Set(slot, value.X, value.Y);
    /// <summary>写入二分量数值。</summary>
    public void Set(Float2Slot slot, double x, double y)
        => Owner.SetLayerSlot(this, slot, () => UniformValue.Float2(x, y));
    /// <summary>写入三分量数值。</summary>
    public void Set(Float3Slot slot, double x, double y, double z)
        => Owner.SetLayerSlot(this, slot, () => UniformValue.Float3(x, y, z));
    /// <summary>写入四分量数值。</summary>
    public void Set(Float4Slot slot, double x, double y, double z, double w)
        => Owner.SetLayerSlot(this, slot, () => UniformValue.Float4(x, y, z, w));
    /// <summary>写入直乘 sRGB 颜色。</summary>
    public void Set(ColorSlot slot, ColorRgba value)
        => Owner.SetLayerSlot(this, slot, () => UniformValue.Color(value));
    /// <summary>将该着色器的一个包图片子输入改为同修订的另一图片。</summary>
    public void Set(TextureSlot slot, ImageHandle image)
        => Owner.SetLayerSlot(this, slot, () => UniformValue.Texture(image));
}
