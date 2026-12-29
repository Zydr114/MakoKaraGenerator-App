using System.Collections.Frozen;
using System.Text.Json;
using MakoKaraGenerator.Media;

namespace MakoKaraGenerator.Export;

/// <summary>导出预设的强类型标识。名称的 camelCase 写法对应稳定的协议 ID。</summary>
public enum ExportVideoFormat
{
    /// <summary>不透明 MP4 / H.264。</summary>
    OpaqueMp4 = 0,

    /// <summary>透明 MOV / ProRes 4444。</summary>
    TransparentProRes4444 = 1,

    /// <summary>不透明 MP4 / H.265 (HEVC)。</summary>
    OpaqueMp4Hevc = 2,

    /// <summary>不透明 WebM / VP9。</summary>
    OpaqueWebmVp9 = 3,

    /// <summary>透明 WebM / VP9 Alpha。</summary>
    TransparentWebmVp9 = 4,

    /// <summary>透明 MOV / QuickTime Animation。</summary>
    TransparentMovAnimation = 5,
}

/// <summary>在导出库的预设枚举和共享的容器、编码规则之间转换。</summary>
public static class ExportVideoFormatExtensions
{
    private static readonly FrozenDictionary<ExportVideoFormat, ExportProfile> Profiles =
        Enum.GetValues<ExportVideoFormat>().ToFrozenDictionary(
            static format => format,
            static format => ExportProfile.Get(JsonNamingPolicy.CamelCase.ConvertName(format.ToString())));

    private static readonly FrozenDictionary<string, ExportVideoFormat> Formats =
        Profiles.ToFrozenDictionary(static item => item.Value.Id, static item => item.Key, StringComparer.Ordinal);

    /// <summary>严格按协议 ID 解析预设，未知格式不得回退为其他容器。</summary>
    public static ExportVideoFormat FromId(string id) => Formats.TryGetValue(id, out var format)
        ? format : throw new ArgumentException("导出格式不受支持。", nameof(id));

    /// <summary>返回当前预设的共享定义。</summary>
    public static ExportProfile Profile(this ExportVideoFormat format) => Profiles.TryGetValue(format, out var profile)
        ? profile : throw new ArgumentOutOfRangeException(nameof(format), format, "导出格式不受支持。");

    /// <summary>当前预设是否需要透明背景。</summary>
    public static bool SupportsAlpha(this ExportVideoFormat format) => format.Profile().HasAlpha;

    /// <summary>默认扩展名（含点）。</summary>
    public static string DefaultExtension(this ExportVideoFormat format) => format.Profile().Extension;
}
