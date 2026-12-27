using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting;

public sealed partial class ResourceCatalog
{
    // 只在真实准入的实例上复制一层声明状态，固定资源和投影元数据保留共享。
    private bool _declaringShaders;
    private bool _shaderDeclarationsClosed;
    private ImmutableDictionary<string, ShaderMetadata> ShaderDefinitions { get; set; }
        = ImmutableDictionary<string, ShaderMetadata>.Empty;

    internal ResourceCatalog WithShaderDefinitions(ImmutableDictionary<string, ShaderMetadata> definitions)
    {
        var result = (ResourceCatalog)MemberwiseClone();
        result.ShaderDefinitions = definitions;
        return result;
    }

    internal ResourceCatalog BeginShaderDeclarations()
    {
        var scope = (ResourceCatalog)MemberwiseClone();
        scope._declaringShaders = true;
        return scope;
    }

    internal void CloseShaderDeclarations()
    {
        if (_declaringShaders) _shaderDeclarationsClosed = true;
    }

    internal void RequireShaderDeclaration()
    {
        if (!_declaringShaders) throw new EffectOutputException("UndeclaredCapability", "包未声明 graph.params.dynamic。");
        if (_shaderDeclarationsClosed) throw new EffectOutputException("InvalidOutputStage", "图和材质参数槽只能在 Declare 中声明。");
    }

    /// <summary>在 Declare 取得本实例的固定图与类型化参数槽入口，未传参数时使用该导出的清单默认值。</summary>
    public GraphResource Graph(string exportId, ParameterValues? parameters = null)
    {
        RequireShaderDeclaration();
        return new(this, GetGraph(exportId), Require(ShaderDefinitions, exportId, "graph"), parameters);
    }

    /// <summary>在 Declare 取得本实例的固定材质与类型化参数槽入口，未传参数时使用该导出的清单默认值。</summary>
    public MaterialResource Material(string exportId, ParameterValues? parameters = null)
    {
        RequireShaderDeclaration();
        return new(this, GetMaterial(exportId), Require(ShaderDefinitions, exportId, "material"), parameters);
    }
}
