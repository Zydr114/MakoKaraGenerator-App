using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

internal sealed record ShaderMetadata(ParameterValues Defaults,
    ImmutableDictionary<(string Node, string Name), UniformValueKind> Slots);

/// <summary>固定导出的类型化参数槽，只在 Declare 创建，真实节点、名字和类型由宿主验证。</summary>
public abstract class ShaderResource
{
    private readonly ShaderMetadata _metadata;
    internal ResourceCatalog Owner { get; }
    internal ShaderResource(ResourceCatalog owner, ShaderMetadata metadata, ParameterValues? parameters)
    {
        Owner = owner;
        _metadata = metadata;
        Parameters = parameters ?? metadata.Defaults;
        Parameters.ValidateResources(owner);
    }
    /// <summary>本次绑定的完整固定参数。</summary>
    public ParameterValues Parameters { get; }

    internal void Validate(string nodeId, string name, UniformValueKind expected)
    {
        Owner.RequireShaderDeclaration();
        if (!_metadata.Slots.TryGetValue((nodeId, name), out var actual))
            throw new EffectOutputException("ShaderSlotUnknown", "找不到可绑定的非数组参数或固定包图片子输入：" + nodeId + "." + name);
        if (expected != actual)
            throw new EffectOutputException("ShaderSlotTypeMismatch", "声明类型与真实着色器参数不一致：" + nodeId + "." + name);
    }

    /// <summary>单分量浮点槽。</summary>
    [System.Diagnostics.CodeAnalysis.SuppressMessage("Naming", "CA1720", Justification = "与 SkSL 和 UniformValue.Float 保持一致。")]
    public FloatSlot Float(string nodeId, string name) => new(this, nodeId, name);
    /// <summary>二分量浮点槽。</summary>
    public Float2Slot Float2(string nodeId, string name) => new(this, nodeId, name);
    /// <summary>三分量浮点槽。</summary>
    public Float3Slot Float3(string nodeId, string name) => new(this, nodeId, name);
    /// <summary>四分量浮点槽。</summary>
    public Float4Slot Float4(string nodeId, string name) => new(this, nodeId, name);
    /// <summary>直乘 sRGB 颜色槽，不与 Float4 互换。</summary>
    public ColorSlot Color(string nodeId, string name) => new(this, nodeId, name);
    /// <summary>着色器直接引用固定包图片的 child 槽，不能替换背景、覆盖、其他图节点或条件输入。</summary>
    public TextureSlot Texture(string nodeId, string name) => new(this, nodeId, name);
}

/// <summary>Declare 中固定的图资源。</summary>
public sealed class GraphResource : ShaderResource
{
    internal GraphResource(ResourceCatalog owner, GraphHandle handle, ShaderMetadata metadata, ParameterValues? parameters)
        : base(owner, metadata, parameters) => Handle = handle;
    /// <summary>该图的原始静态资源句柄。</summary>
    public GraphHandle Handle { get; }
}

/// <summary>Declare 中固定的材质资源。使用 Value 安装，用 BindMaterial 更新已安装的同一导出。</summary>
public sealed class MaterialResource : ShaderResource
{
    internal MaterialResource(ResourceCatalog owner, MaterialHandle handle, ShaderMetadata metadata, ParameterValues? parameters)
        : base(owner, metadata, parameters)
    {
        Handle = handle;
        Value = MaterialValue.PackageExport(handle, Parameters);
    }
    /// <summary>材质的原始静态资源句柄。</summary>
    public MaterialHandle Handle { get; }
    /// <summary>可供 SetFill 和描边使用的完整包材质。</summary>
    public MaterialValue Value { get; }
}

/// <summary>属于固定声明资源的单个着色器节点参数槽。</summary>
public abstract class ShaderSlot
{
    internal ShaderSlot(ShaderResource source, string nodeId, string name, UniformValueKind kind)
    {
        source.Validate(nodeId, name, kind);
        Resource = source; NodeId = nodeId; Name = name;
    }
    internal ShaderResource Resource { get; }
    /// <summary>着色器节点身份。</summary>
    public string NodeId { get; }
    /// <summary>节点内的参数名或 child 名。</summary>
    public string Name { get; }
}

/// <summary>Float 类型参数槽。</summary>
public sealed class FloatSlot : ShaderSlot
{
    internal FloatSlot(ShaderResource source, string nodeId, string name)
        : base(source, nodeId, name, UniformValueKind.Float) { }
}

/// <summary>Float2 类型参数槽。</summary>
public sealed class Float2Slot : ShaderSlot
{
    internal Float2Slot(ShaderResource source, string nodeId, string name)
        : base(source, nodeId, name, UniformValueKind.Float2) { }
}

/// <summary>Float3 类型参数槽。</summary>
public sealed class Float3Slot : ShaderSlot
{
    internal Float3Slot(ShaderResource source, string nodeId, string name)
        : base(source, nodeId, name, UniformValueKind.Float3) { }
}

/// <summary>Float4 类型参数槽。</summary>
public sealed class Float4Slot : ShaderSlot
{
    internal Float4Slot(ShaderResource source, string nodeId, string name)
        : base(source, nodeId, name, UniformValueKind.Float4) { }
}

/// <summary>Color 类型参数槽。</summary>
public sealed class ColorSlot : ShaderSlot
{
    internal ColorSlot(ShaderResource source, string nodeId, string name)
        : base(source, nodeId, name, UniformValueKind.Color) { }
}

/// <summary>Texture 类型参数槽。</summary>
public sealed class TextureSlot : ShaderSlot
{
    internal TextureSlot(ShaderResource source, string nodeId, string name)
        : base(source, nodeId, name, UniformValueKind.Texture) { }
}
