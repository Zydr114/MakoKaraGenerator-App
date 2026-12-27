using System.Collections.Immutable;
using System.Globalization;
using System.Text.Json;

namespace MakoKaraGenerator.Core.Effects;

/// <summary>开发期显式并存的包合同；不会从产品版本猜测 SDK 或授予未实现能力。</summary>
public static class EffectPackageProfiles
{
    /// <summary>SDK 2.0 的包身份，补丁号在当前次版本内兼容。</summary>
    public static EffectPackageProfile V2Minor0 { get; } = new(3, "2.0.0", "skia-ganesh-3.119.4-v2");
    /// <summary>SDK 2.1 的包身份，补丁号在当前次版本内兼容。</summary>
    public static EffectPackageProfile V2Minor1 { get; } = new(3, "2.1.0", "skia-ganesh-3.119.4-v2");
    /// <summary>SDK 2.2 的包身份，补丁号在当前次版本内兼容。</summary>
    public static EffectPackageProfile V2Minor2 { get; } = new(3, "2.2.0", "skia-ganesh-3.119.4-v2");
    /// <summary>SDK 2.3 的包身份，补丁号在当前次版本内兼容。</summary>
    public static EffectPackageProfile V2Minor3 { get; } = new(3, "2.3.0", "skia-ganesh-3.119.4-v2");
    /// <summary>SDK 2.4 的包身份，补丁号在当前次版本内兼容。</summary>
    public static EffectPackageProfile V2Minor4 { get; } = new(3, "2.4.0", "skia-ganesh-3.119.4-v2");
    /// <summary>SDK 2.5 的包身份，补丁号在当前次版本内兼容。</summary>
    public static EffectPackageProfile V2Minor5 { get; } = new(3, "2.5.0", "skia-ganesh-3.119.4-v2");
    /// <summary>SDK 2.6 的包身份，补丁号在当前次版本内兼容。</summary>
    public static EffectPackageProfile V2Minor6 { get; } = new(3, "2.6.0", "skia-ganesh-3.119.4-v2");
    /// <summary>SDK 2.7 的包身份，补丁号在当前次版本内兼容。</summary>
    public static EffectPackageProfile V2Minor7 { get; } = new(3, "2.7.0", "skia-ganesh-3.119.4-v2");
    /// <summary>SDK 2.8 的包身份，补丁号在当前次版本内兼容。</summary>
    public static EffectPackageProfile V2Minor8 { get; } = new(3, "2.8.0", "skia-ganesh-3.119.4-v2");
    /// <summary>SDK 2.9 的包身份，补丁号在当前次版本内兼容。</summary>
    public static EffectPackageProfile V2Minor9 { get; } = new(3, "2.9.0", "skia-ganesh-3.119.4-v2");
    /// <summary>SDK 2.10 新增网格构建方法，沿用 2.9 的所有权限。</summary>
    public static EffectPackageProfile V2 { get; } = new(3, "2.10.0", "skia-ganesh-3.119.4-v2");
    /// <summary>与 Worker 握手的次版本支持表，按 minor 排序。</summary>
    public static ImmutableArray<EffectPackageProfile> SupportedV2Profiles { get; } = [V2Minor0, V2Minor1, V2Minor2, V2Minor3, V2Minor4, V2Minor5, V2Minor6, V2Minor7, V2Minor8, V2Minor9, V2];
    internal const bool EnableV2ParticlesAndVisuals = true;
    private static readonly ImmutableHashSet<string> V20Capabilities = BuildV2Capabilities();
    private static readonly ImmutableHashSet<string> V21Capabilities = V20Capabilities.Union([
        "image.graph.weight", "style.glow.transient", "style.shadow.transient"]);
    private static readonly ImmutableHashSet<string> V22Capabilities = V21Capabilities.Union([
        "cluster.opacity", "line.opacity", "timeline.events.v2"]);
    private static readonly ImmutableHashSet<string> V23Capabilities = V22Capabilities.Union([
        "geometry.outline", "sweep.ink"]);
    private static readonly ImmutableHashSet<string> V24Capabilities = V23Capabilities.Union([
        "material.localUV", "graph.space.local", "graph.params.dynamic", "shader.stdlib.v1"]);
    private static readonly ImmutableHashSet<string> V25Capabilities = V24Capabilities.Union([
        "geometry.deformer", "visuals.dynamicPath", "visuals.mesh2d", "visuals.ribbon", "visuals.polyline", "visuals.instances", "visuals.layers.extended"]);
    private static readonly ImmutableHashSet<string> V26Capabilities = V25Capabilities.Union([
        "graph.surface.float", "material.glyphSdf", "material.layer.transient", "graph.nodes.v2"]);
    private static readonly ImmutableHashSet<string> V27Capabilities = V26Capabilities.Union([
        "audio.spectrum", "audio.rhythm", "audio.gpuTexture", "particles.sources.v2", "particles.attachment"]);
    private static readonly ImmutableHashSet<string> V28Capabilities = V27Capabilities.Union([
        "transform.25d", "visuals.textSurface", "geometry.history", "visuals.afterimages"]);
    private static readonly ImmutableHashSet<string> V29Capabilities = V28Capabilities.Union([
        "visuals.replacement"]);
    private static readonly ImmutableArray<ImmutableHashSet<string>> ByMinor =
        [V20Capabilities, V21Capabilities, V22Capabilities, V23Capabilities, V24Capabilities, V25Capabilities, V26Capabilities, V27Capabilities, V28Capabilities, V29Capabilities, V29Capabilities];
    /// <summary>当前宿主已接通的能力全集。</summary>
    public static IReadOnlySet<string> SupportedV2Capabilities => ByMinor[^1];

    /// <summary>指定 SDK 次版本实际可用的能力集合，供包准入与 Worker 握手共同使用。</summary>
    public static IReadOnlySet<string> CapabilitiesFor(EffectPackageProfile profile)
    {
        RequireSupported(profile);
        TryVersion(profile.SdkVersion, out _, out int minor);
        return ByMinor[minor];
    }

    private static ImmutableHashSet<string> BuildV2Capabilities()
    {
        var text = ImmutableHashSet.Create(StringComparer.Ordinal,
        "token.affine", "line.affine", "group.affine", "mark.affine", "cluster.affine", "token.opacity", "group.opacity",
        "style.fill", "style.stroke", "style.shadow", "style.glow", "style.wipe", "timeline.index", "line.exit",
        "token.warp", "cluster.warp", "mark.warp", "visuals.paths", "image.graph", "image.graph.group", "material.uniform",
        EffectPackageSvgResources.VectorCapability, EffectPackageSvgResources.AtlasCapability, EffectPackageMediaQueries.Capability);
        return EnableV2ParticlesAndVisuals ? text.Union(["particles.continuous", "particles.burst", "visuals.dots",
            "visuals.segments", "visuals.trails", "visuals.sprites"]) : text;
    }

    /// <summary>是否是明确支持的 SDK v2 包身份；不只比较 SDK 数字。</summary>
    public static bool IsSupported(EffectPackageProfile profile)
        => profile is not null && profile.PackageVersion == V2.PackageVersion && profile.ShaderProfile == V2.ShaderProfile
            && TryVersion(profile.SdkVersion, out int major, out int minor) && major == 2
            && SupportedV2Profiles.Any(supported => TryVersion(supported.SdkVersion, out int supportedMajor, out int supportedMinor)
                && major == supportedMajor && minor == supportedMinor);

    /// <summary>严格校验两个规范三段 SDK 版本号并比较主次版本是否一致。</summary>
    public static bool IsSameMinor(string? left, string? right)
        => left is not null && right is not null
            && TryVersion(left, out int leftMajor, out int leftMinor)
            && TryVersion(right, out int rightMajor, out int rightMinor)
            && leftMajor == rightMajor && leftMinor == rightMinor;
    /// <summary>当前包执行合同采用的独立 SkSL 程序 ABI；不将 v2 的 Vulkan 执行身份当作程序格式。</summary>
    public static string ShaderProgramProfile(EffectPackageProfile profile)
    {
        RequireSupported(profile);
        return ShaderProgramDefinition.RasterProfile;
    }
    /// <summary>拒绝未知或已退出的旧包／SDK／shader profile，显式阻断 v1。</summary>
    public static void RequireSupported(EffectPackageProfile profile)
    {
        if (!IsSupported(profile)) throw Mismatch();
    }
    /// <summary>只为选择严格读取器检查清单身份；完整字段、字节与能力随后仍须验证。</summary>
    public static EffectPackageProfile SelectSupported(ReadOnlyMemory<byte> manifest)
    {
        using JsonDocument json = EffectPackageJson.ReadJson(manifest, "manifest.json");
        JsonElement root = json.RootElement;
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("packageVersion", out var value)
            || value.ValueKind != JsonValueKind.Number || !value.TryGetInt32(out int version)) throw Mismatch();
        var profile = new EffectPackageProfile(version, EffectPackageJson.RequiredText(root, "sdkVersion", "manifest.json"),
            EffectPackageJson.RequiredText(root, "shaderProfile", "manifest.json"));
        RequireSupported(profile);
        return SupportedV2Profiles.First(item => IsSameMinor(item.SdkVersion, profile.SdkVersion));
    }

    internal static bool SupportsV21(EffectPackageProfile profile)
        => TryVersion(profile.SdkVersion, out _, out int minor) && minor >= 1;

    internal static bool Compatible(EffectPackageProfile actual, EffectPackageProfile supported)
        => IsSupported(supported) && IsSupported(actual)
            && TryVersion(actual.SdkVersion, out _, out int requiredMinor)
            && TryVersion(supported.SdkVersion, out _, out int supportedMinor) && requiredMinor <= supportedMinor;
    internal static void RequireCapability(string capability, string path)
    {
        if (!SupportedV2Capabilities.Contains(capability))
            throw new EffectPackageException("PackageCapabilityUnsupported", path, "宿主尚不支持必须能力：" + capability);
    }
    // SVG 与 media 描述可在执行器开通前完整验证；只能由 Definition 的 supported 门禁批准运行。
    internal static void RequireKnownCapability(string capability, string path)
    {
        if (capability is EffectPackageSvgResources.VectorCapability or EffectPackageSvgResources.AtlasCapability or EffectPackageMediaQueries.Capability) return;
        RequireCapability(capability, path);
    }
    private static bool TryVersion(string text, out int major, out int minor)
    {
        major = minor = -1;
        if (string.IsNullOrEmpty(text)) return false;
        string[] parts = text.Split('.');
        if (parts.Length != 3) return false;
        int[] values = new int[3];
        for (int i = 0; i < parts.Length; i++)
            if (parts[i].Length == 0 || parts[i].Length > 1 && parts[i][0] == '0'
                || !int.TryParse(parts[i], NumberStyles.None, CultureInfo.InvariantCulture, out values[i])) return false;
        major = values[0]; minor = values[1]; return true;
    }
    private static EffectPackageException Mismatch()
        => new("PackageProfileMismatch", "manifest.json", "包版本、SDK 或 shader profile 不属于明确支持的 v2 合同。");
}
