using System.Collections.Immutable;
using System.Globalization;
using System.Text.Json;

namespace MakoKaraGenerator.Core.Effects;

/// <summary>宿主与 Worker 使用相同的包身份和能力集合。SDK 次版本必须匹配，允许补丁号不同。</summary>
public static class EffectPackageProfiles
{
    /// <summary>当前唯一支持的 SDK 2.10 包身份。</summary>
    public static EffectPackageProfile V2 { get; } = new(3, "2.10.0", "skia-ganesh-3.119.4-v2");
    /// <summary>与 Worker 握手时声明的身份。</summary>
    public static ImmutableArray<EffectPackageProfile> SupportedV2Profiles { get; } = [V2];

    /// <summary>SDK 2.10 原始签名之后的第一批增量。仅用于包级最低 API 要求，不授予输出权限。</summary>
    public const string Api210R1 = "sdk.api.2.10.r1";

    /// <summary>当前宿主已接通的能力全集。</summary>
    public static IReadOnlySet<string> SupportedV2Capabilities { get; } = ImmutableHashSet.Create(StringComparer.Ordinal,
        Api210R1, "token.typography", "cluster.font", "typography.read", "resources.fontHandle", EffectGlyphSet.Capability, "cluster.style",
        "token.affine", "line.affine", "group.affine", "mark.affine", "cluster.affine",
        "token.opacity", "group.opacity", "cluster.opacity", "line.opacity", "timeline.index", "timeline.events.v2", "line.exit",
        "style.fill", "style.stroke", "style.shadow", "style.glow", "style.wipe", "style.glow.transient", "style.shadow.transient",
        "token.warp", "cluster.warp", "cluster.glyph", "cluster.glyphLayers", "mark.warp", "geometry.outline", "sweep.ink", "geometry.deformer", "geometry.history", "transform.25d",
        "image.graph", "image.graph.group", "image.graph.weight", "graph.space.local", "graph.params.dynamic", "shader.stdlib.v1",
        "graph.surface.float", "graph.nodes.v2", "material.uniform", "material.localUV", "material.glyphSdf", "material.layer.transient",
        "audio.spectrum", "audio.rhythm", "audio.gpuTexture", "particles.continuous", "particles.burst", "particles.sources.v2", "particles.attachment",
        "visuals.paths", "visuals.dots", "visuals.segments", "visuals.trails", "visuals.sprites", "visuals.dynamicPath",
        "visuals.mesh2d", "visuals.ribbon", "visuals.polyline", "visuals.instances", "visuals.layers.extended",
        "visuals.textSurface", "visuals.afterimages", "visuals.replacement", "sweep.mask", "visuals.attachment",
        EffectPackageSvgResources.VectorCapability, EffectPackageSvgResources.AtlasCapability, EffectPackageMediaQueries.Capability);

    /// <summary>先验证完整包身份，避免向已退出的 SDK 授予当前能力。</summary>
    public static IReadOnlySet<string> CapabilitiesFor(EffectPackageProfile profile)
    {
        RequireSupported(profile);
        return SupportedV2Capabilities;
    }

    /// <summary>包格式、着色器身份与 SDK 主次版本均须匹配。</summary>
    public static bool IsSupported(EffectPackageProfile profile)
        => profile is not null && profile.PackageVersion == V2.PackageVersion && profile.ShaderProfile == V2.ShaderProfile
            && IsSameMinor(profile.SdkVersion, V2.SdkVersion);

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
        return V2;
    }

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
        => new("PackageProfileMismatch", "manifest.json", "仅支持 packageVersion 3、SDK 2.10.x 和 skia-ganesh-3.119.4-v2。旧包须迁移并重新验证。");
}
