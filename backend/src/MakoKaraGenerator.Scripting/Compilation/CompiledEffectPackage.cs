using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Execution;
using MakoKaraGenerator.Scripting.Loading;

namespace MakoKaraGenerator.Scripting.Compilation;

/// <summary>全部包资源和导出的正式门禁及固定 SDK 投影；工程持久化／主画布协调器另行接入。</summary>
public sealed partial class CompiledEffectPackage
{
    private const int MaxMemoryCacheEntries = 64;

    private readonly record struct PackageCacheKey(
        string PackageId,
        string Revision,
        object? ImageValidatorKey,
        object? ShaderValidatorKey,
        object? GraphValidatorKey,
        object? MaterialValidatorKey,
        object? SvgValidatorKey);

    private sealed class CompilerPackageCache
    {
        private readonly object _gate = new();
        private readonly Dictionary<PackageCacheKey, (CompiledEffectPackage Package, long Stamp)> _entries = [];
        private long _stamp;

        public bool TryGet(PackageCacheKey key, out CompiledEffectPackage package)
        {
            lock (_gate)
            {
                if (_entries.TryGetValue(key, out var entry))
                {
                    _entries[key] = (entry.Package, ++_stamp);
                    package = entry.Package;
                    return true;
                }
            }
            package = null!;
            return false;
        }

        public void Set(PackageCacheKey key, CompiledEffectPackage package)
        {
            lock (_gate)
            {
                _entries[key] = (package, ++_stamp);
                if (_entries.Count > MaxMemoryCacheEntries)
                {
                    PackageCacheKey oldestKey = default;
                    long oldestStamp = long.MaxValue;
                    foreach (var pair in _entries)
                    {
                        if (pair.Value.Stamp < oldestStamp)
                        {
                            oldestStamp = pair.Value.Stamp;
                            oldestKey = pair.Key;
                        }
                    }
                    _entries.Remove(oldestKey);
                }
            }
        }
    }

    private static readonly ConditionalWeakTable<IScriptCompilationService, CompilerPackageCache> MemoryCache = new();

    private static object? ValidatorCacheKey(object? validator)
    {
        if (validator is null) return null;
        var type = validator.GetType();
        // 内置无状态 Skia 验证器按类型匹配，确保跨重载命中缓存；外部/测试自定义验证器按实例隔离。
        return string.Equals(type.Namespace, "MakoKaraGenerator.Rendering.Skia", StringComparison.Ordinal) ? type : validator;
    }

    private readonly ScriptCompilationResult? _artifact;
    private CompiledEffectPackage(EffectPackageDefinition definition, ScriptCompilationResult? artifact, ResourceCatalog resources)
    { Definition = definition; _artifact = artifact; Resources = resources; }
    /// <summary>已经解析的唯一参数／导出元数据。</summary>
    public EffectPackageDefinition Definition { get; }
    /// <summary>实际存在的 C# 编译结果；纯材质／图包读取此属性明确失败，不制造空 DLL。</summary>
    public ScriptCompilationResult Artifact => _artifact ?? throw new EffectPackageException("PackageCSharpArtifactUnavailable", "files", "此包没有 C# 源码或 DLL。");
    /// <summary>实际 C# 结果；没有 C# 文件时为 null。</summary>
    public ScriptCompilationResult? ControllerArtifact => _artifact;
    /// <summary>全部资源门禁和实际 C# 编译是否成功；没有 C# 不等于失败。</summary>
    public bool Succeeded => _artifact?.Succeeded ?? true;
    /// <summary>完整验证后的材质／图导出及图片；源码失败时为空，不留下可启用部分包。</summary>
    public ResourceCatalog Resources { get; }

    /// <summary>完整验证图片、离线编译并反射全部入口；反射不运行作者构造或初始化。</summary>
    public static Task<CompiledEffectPackage> CompileAsync(EffectPackageDefinition definition, IScriptCompilationService compiler,
        IPackageImageValidator? imageValidator = null, CancellationToken cancellationToken = default)
        => CompileAsync(definition, compiler, imageValidator, null, cancellationToken);

    /// <summary>由实际后端检查所有图片／shader，再编译全部控制器；缺少所需验证器拒绝启用。</summary>
    public static Task<CompiledEffectPackage> CompileAsync(EffectPackageDefinition definition, IScriptCompilationService compiler,
        IPackageImageValidator? imageValidator, IPackageShaderValidator? shaderValidator, CancellationToken cancellationToken = default)
        => CompileAsync(definition, compiler, imageValidator, shaderValidator, null, cancellationToken);

    /// <summary>由正式后端验证全部图片、程序及图，再编译控制器；不会给未启用导出伪造句柄。</summary>
    public static Task<CompiledEffectPackage> CompileAsync(EffectPackageDefinition definition, IScriptCompilationService compiler,
        IPackageImageValidator? imageValidator, IPackageShaderValidator? shaderValidator, IPackageImageGraphValidator? graphValidator,
        CancellationToken cancellationToken = default)
        => CompileAsync(definition, compiler, imageValidator, shaderValidator, graphValidator, null, cancellationToken);

    /// <summary>验证全部程序、图、图片、材质回退和实际源码；纯资源包不需要假控制器。</summary>
    public static Task<CompiledEffectPackage> CompileAsync(EffectPackageDefinition definition, IScriptCompilationService compiler,
        IPackageImageValidator? imageValidator, IPackageShaderValidator? shaderValidator, IPackageImageGraphValidator? graphValidator,
        IPackageMaterialValidator? materialValidator, CancellationToken cancellationToken = default)
        => CompileAsync(definition, compiler, imageValidator, shaderValidator, graphValidator, materialValidator, null, cancellationToken);

    /// <summary>全部 SVG 描述包括未引用资源均须通过正式验证并核对闭包，才能发布固定资源目录。</summary>
    public static async Task<CompiledEffectPackage> CompileAsync(EffectPackageDefinition definition, IScriptCompilationService compiler,
        IPackageImageValidator? imageValidator, IPackageShaderValidator? shaderValidator, IPackageImageGraphValidator? graphValidator,
        IPackageMaterialValidator? materialValidator, IPackageSvgValidator? svgValidator, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(definition); ArgumentNullException.ThrowIfNull(compiler);
        cancellationToken.ThrowIfCancellationRequested();
        if (!definition.ImagePaths.IsEmpty && imageValidator is null)
            throw new EffectPackageException("PackageImageValidatorMissing", "files", "图片须由实际后端完整解码，不能只按文件声明建立句柄。");
        if (!definition.ShaderPrograms.IsEmpty && shaderValidator is null)
            throw new EffectPackageException("PackageShaderValidatorMissing", "files", "包内全部 shader 须实际编译和反射，不能只接受声明或部分启用控制器。");
        if (!definition.ImageGraphs.IsEmpty && graphValidator is null)
            throw new EffectPackageException("PackageImageGraphValidatorMissing", "files", "包内全部图须由正式后端验证，不能忽略图资源而部分启用。");
        if (!definition.Materials.IsEmpty && materialValidator is null)
            throw new EffectPackageException("PackageMaterialValidatorMissing", "exports", "全部材质回退须由生产后端检查，不能只运行控制器部分。");
        var cacheKey = new PackageCacheKey(
            definition.Contents.PackageId,
            definition.Contents.Revision,
            definition.ImagePaths.IsEmpty ? null : ValidatorCacheKey(imageValidator),
            definition.ShaderPrograms.IsEmpty ? null : ValidatorCacheKey(shaderValidator),
            definition.ImageGraphs.IsEmpty ? null : ValidatorCacheKey(graphValidator),
            definition.Materials.IsEmpty ? null : ValidatorCacheKey(materialValidator),
            definition.SvgResources.ById.IsEmpty ? null : ValidatorCacheKey(svgValidator));
        var compilerCache = MemoryCache.GetOrCreateValue(compiler);
        if (compilerCache.TryGet(cacheKey, out var cachedPackage))
            return cachedPackage;
        await Task.Run(() =>
        {
            PackageSvgValidation.Validate(definition.Contents, definition.SvgResources, svgValidator, cancellationToken);
            if (!definition.ShaderPrograms.IsEmpty) shaderValidator!.Validate(definition.ShaderPrograms, cancellationToken);
            foreach (var path in definition.ImagePaths)
            {
                cancellationToken.ThrowIfCancellationRequested();
                imageValidator!.Validate(definition.Contents.Files.Single(file => file.Path == path), cancellationToken);
            }
            if (!definition.ImageGraphs.IsEmpty) graphValidator!.Validate(definition.ImageGraphs, cancellationToken);
            if (!definition.Materials.IsEmpty) materialValidator!.Validate(definition.Materials, cancellationToken);
        }, cancellationToken).ConfigureAwait(false);
        ScriptCompilationResult? artifact = null;
        if (!definition.Controllers.IsEmpty || definition.Contents.Files.Any(file => file.Role == "csharp"))
            artifact = await compiler.CompileAsync(EffectPackageSources.Read(definition.Contents),
                definition.Controllers.Select(controller => controller.EntryType), cancellationToken).ConfigureAwait(false);
        if (artifact is { Succeeded: true })
        {
            using ScriptModule module = ScriptModule.AcquireShared(artifact.ArtifactHash, artifact.PeImage.AsMemory(), artifact.PdbImage.AsMemory());
            foreach (var controller in definition.Controllers)
            {
                cancellationToken.ThrowIfCancellationRequested();
                try
                {
                    module.ValidateEntry<V2.IPureKaraokeEffect>(controller.EntryType);
                }
                catch (Exception error) when (error is not OperationCanceledException)
                { throw new EffectPackageException("PackageEntryInvalid", "exports." + controller.Id + ".entryType", "真实 DLL 入口缺失或不符合公共 SDK 构造合同。", error); }
            }
        }
        cancellationToken.ThrowIfCancellationRequested();
        var result = new CompiledEffectPackage(definition, artifact, artifact is { Succeeded: false } ? ResourceCatalog.Empty
            : EffectPackageResourceCatalog.Create(definition));
        if (result.Succeeded)
            compilerCache.Set(cacheKey, result);
        return result;
    }

    /// <summary>按导出建立生产帧描述；只接受当前真实 writer，未实施能力和跨输出旁路明确失败。</summary>
    public CompiledFrameEffect CreateEffect(string exportId, EffectInstanceId instanceId, EffectBinding binding, ulong seed,
        ReadOnlyMemory<byte> parameterOverrides = default, SourceSubscription? subscription = null, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(binding); cancellationToken.ThrowIfCancellationRequested();
        EnsureSucceeded();
        if (Definition.GetExport(exportId) is EffectGraphDefinition graph)
        {
            DirectGraphEffectValidation.Validate(Definition, graph, binding);
            var graphParameters = ResolveParameters(exportId, parameterOverrides, cancellationToken);
            return new(instanceId, null, null, graphParameters, binding, EffectCapabilities.ImageEffects)
            { Resources = Resources, Seed = seed, Subscription = subscription ?? new SourceSubscription.BoundSources(),
                PackageDeclaration = graph, PackageDefinition = Definition };
        }
        var controller = Definition.GetController(exportId);
        string bindingKind = binding switch
        {
            EffectBinding.Project => "project", EffectBinding.Branch => "branch", EffectBinding.Lines => "lines",
            EffectBinding.Tokens => "tokens", EffectBinding.Clips => "clips", EffectBinding.Node => "node", _ => throw new ArgumentException("未知绑定。", nameof(binding)),
        };
        if (!controller.BindingKinds.Contains(bindingKind, StringComparer.Ordinal))
            throw new EffectPackageException("PackageBindingNotAllowed", "exports." + exportId + ".bindingKinds", "导出未允许此绑定类别。");
        EffectCapabilities capabilities = EffectCapabilities.None;
        foreach (var output in controller.Outputs)
        {
            string path = "exports." + exportId + ".outputs." + output.Id;
            if (output.Kind is not ("VisualTransform" or "StyleModulation" or "Overlay" or "ImageGraph"))
                throw new EffectPackageException("PackageWriterPending", path, "SDK v2 尚未接通此输出阶段：" + output.Kind);
            if (output.Kind == "ImageGraph" && output.Target is not ("tokenFamily" or "line" or "textMark" or "group"))
                throw new EffectPackageException("PackageWriterPending", path, "SDK v2 此图目标的生产调度尚未接通。");
            if (output.Kind == "ImageGraph" && !controller.Capabilities.Contains(V2.CapabilityNames.ImageGraph, StringComparer.Ordinal))
                throw new EffectPackageException("PackageCapabilityMissing", path, "图控制器必须声明 image.graph 能力。");
            if (output.Kind == "ImageGraph" && output.Target == "group")
            {
                GroupGraphEffectAdmission.Validate(Definition, output, binding, path);
                if (controller.Outputs.Count(item => item.Kind == "ImageGraph" && item.Target == "group") != 1)
                    throw new EffectPackageException("PackageOutputPlanPending", path, "组图须有唯一同类别输出，不能猜测执行计划。");
            }
            // v2 的有限能力已由完整包解析器与包级 requires 共同校验。
            if (!output.DependsOn.IsEmpty) throw new EffectPackageException("PackageOutputPlanPending", path + ".dependsOn", "依赖已校验，但跨输出执行／旁路计划尚未接入。");
            if (output.Bypass is not null && output.Kind != "ImageGraph")
                throw new EffectPackageException("PackageOutputPlanPending", path + ".bypass", "此旁路尚不能通过生产输出计划执行。");
            capabilities |= (output.Kind, output.Target) switch
            {
                ("VisualTransform", "tokenFamily" or "line" or "group" or "textMark" or "baseToken" or "cluster") => EffectCapabilities.Transforms,
                ("StyleModulation", "tokenFamily" or "textMark" or "group" or "baseToken") => EffectCapabilities.Style,
                ("Overlay", "tokenFamily" or "line" or "textMark" or "canvas") => EffectCapabilities.Overlay,
                ("ImageGraph", "tokenFamily" or "line" or "group" or "textMark") => EffectCapabilities.ImageEffects,
                _ => throw new EffectPackageException("PackageWriterPending", path, "当前生产运行时尚未提供此输出和目标组合。"),
            };
        }
        var parameters = ResolveParameters(exportId, parameterOverrides, cancellationToken);
        return new(instanceId, Artifact, controller.EntryType, parameters, binding, capabilities)
        { Resources = Resources, Seed = seed, Subscription = subscription ?? new SourceSubscription.BoundSources(), PackageDeclaration = controller, PackageDefinition = Definition };
    }
    /// <summary>解析任一种导出的完整参数，保留资源修订和九类真实值。</summary>
    public ParameterValues ResolveParameters(string exportId, ReadOnlyMemory<byte> overrides = default, CancellationToken cancellationToken = default)
    {
        EnsureSucceeded();
        var resolved = Definition.ResolveParameters(exportId, overrides, cancellationToken);
        ParameterValues values = new(resolved.Select(pair => KeyValuePair.Create(pair.Key, ToSdk(pair.Value))));
        values.ValidateResources(Resources); return values;
    }
    private void EnsureSucceeded()
    { if (!Succeeded) throw new EffectPackageException("PackageCompilationFailed", "files", "当前包源码未成功编译，不能启用部分资源或旧 DLL。"); }
    private ParameterValue ToSdk(EffectParameterValue value) => value switch
    {
        EffectParameterValue.Number number => new ParameterValue.Number(number.Value),
        EffectParameterValue.Whole integer => new ParameterValue.Whole(integer.Value),
        EffectParameterValue.Toggle boolean => new ParameterValue.Toggle(boolean.Value),
        EffectParameterValue.Duration duration => new ParameterValue.Duration(duration.Value),
        EffectParameterValue.Choice choice => new ParameterValue.Choice(choice.Value),
        EffectParameterValue.Text text => new ParameterValue.Text(text.Value),
        EffectParameterValue.Color color => new ParameterValue.Color(new(color.R, color.G, color.B, color.A)),
        EffectParameterValue.Asset asset => new ParameterValue.Asset(Resources.GetImage(asset.Path)),
        EffectParameterValue.Curve curve => new ParameterValue.Curve(curve.Value.Kind switch
        {
            "easing" => new CurveValue.Easing(curve.Value.Easing switch
            { "linear" => EasingKind.Linear, "easeOut" => EasingKind.EaseOut, "easeInOut" => EasingKind.EaseInOut, _ => throw new InvalidOperationException() }),
            "cubicBezier" => new CurveValue.CubicBezier(new(curve.Value.Points[0].X, curve.Value.Points[0].Y), new(curve.Value.Points[1].X, curve.Value.Points[1].Y)),
            "controlPoints" => new CurveValue.ControlPoints([.. curve.Value.Points.Select(point => new Point2(point.X, point.Y))]),
            _ => throw new InvalidOperationException(),
        }),
        _ => throw new InvalidOperationException("未知参数投影。"),
    };
}
