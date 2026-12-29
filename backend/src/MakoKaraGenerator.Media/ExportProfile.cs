using System.Collections.Immutable;
using System.Diagnostics.CodeAnalysis;

namespace MakoKaraGenerator.Media;

/// <summary>封闭的导出预设。Host、Worker 和报告校验使用同一份定义，外部只提交稳定 ID。</summary>
#if EXPORT_CONTRACT
internal
#else
public
#endif
sealed class ExportProfile
{
    private sealed record Container(string Muxer, string Demuxer, string Extension, string ContentType, bool FastStart);
    private static readonly Container Mp4 = new("mp4", "mov", ".mp4", "video/mp4", true);
    private static readonly Container Mov = new("mov", "mov", ".mov", "video/quicktime", true);
    private static readonly Container Webm = new("webm", "matroska", ".webm", "video/webm", false);

    private readonly Container _container;
    private ExportProfile(string id, Container container, string codec, string encoder, string pixels,
        string audio, bool alpha = false, bool even = false, bool hardware = false, bool zeroCopy = false)
    {
        Id = id;
        _container = container;
        VideoCodec = codec;
        SoftwareEncoder = encoder;
        PixelFormat = pixels;
        AudioCodec = audio;
        HasAlpha = alpha;
        RequiresEvenDimensions = even;
        SupportsHardware = hardware;
        SupportsZeroCopy = zeroCopy;
    }

    /// <summary>全部可选预设，顺序与枚举值无关。</summary>
    public static ImmutableArray<ExportProfile> All { get; } =
    [
        new("opaqueMp4", Mp4, "h264", "libx264", "yuv420p", "aac", even: true, hardware: true, zeroCopy: true),
        new("transparentProRes4444", Mov, "prores", "prores_ks", "yuva444p10le", "pcm_s16le", alpha: true),
        new("opaqueMp4Hevc", Mp4, "hevc", "libx265", "yuv420p", "aac", even: true, hardware: true),
        new("opaqueWebmVp9", Webm, "vp9", "libvpx-vp9", "yuv420p", "opus"),
        new("transparentWebmVp9", Webm, "vp9", "libvpx-vp9", "yuva420p", "opus", alpha: true),
        new("transparentMovAnimation", Mov, "qtrle", "qtrle", "argb", "pcm_s16le", alpha: true),
    ];

    /// <summary>按公开格式 ID 查找。</summary>
    public static bool TryGet(string? id, [NotNullWhen(true)] out ExportProfile? profile)
    {
        profile = All.FirstOrDefault(item => item.Id == id);
        return profile is not null;
    }

    /// <summary>按已验证的 ID 取预设，拒绝未知格式。</summary>
    public static ExportProfile Get(string id) => TryGet(id, out var profile)
        ? profile : throw new ArgumentException("导出格式不受支持。", nameof(id));

    /// <summary>取已登记媒体类型的下载扩展名。</summary>
    public static string ExtensionForContentType(string contentType) =>
        All.FirstOrDefault(item => item.ContentType == contentType)?.Extension
        ?? throw new ArgumentException("导出媒体类型不受支持。", nameof(contentType));

    /// <summary>取文件集内子项的 MIME 类型。</summary>
    public static string ContentTypeForFile(string name) =>
        All.FirstOrDefault(item => item.Extension == Path.GetExtension(name))?.ContentType
        ?? throw new ArgumentException("导出文件类型不受支持。", nameof(name));

    /// <summary>协议使用的格式 ID。</summary>
    public string Id { get; }
    /// <summary>输出封装器。</summary>
    public string Muxer => _container.Muxer;
    /// <summary>产物复验时允许的解封装器。</summary>
    public string Demuxer => _container.Demuxer;
    /// <summary>含点的扩展名。</summary>
    public string Extension => _container.Extension;
    /// <summary>视频 MIME 类型。</summary>
    public string ContentType => _container.ContentType;
    /// <summary>容器是否使用 faststart。</summary>
    public bool SupportsFastStart => _container.FastStart;
    /// <summary>视频流编码名。</summary>
    public string VideoCodec { get; }
    /// <summary>软件视频编码器。</summary>
    public string SoftwareEncoder { get; }
    /// <summary>提交给编码器的目标像素格式。</summary>
    public string PixelFormat { get; }
    /// <summary>音频流编码名。</summary>
    public string AudioCodec { get; }
    /// <summary>重编码使用的音频编码器。</summary>
    public string AudioEncoder => AudioCodec == "opus" ? "libopus" : AudioCodec;
    /// <summary>是否需要透明背景和 Alpha 平面。</summary>
    public bool HasAlpha { get; }
    /// <summary>是否要求偶数宽高。</summary>
    public bool RequiresEvenDimensions { get; }
    /// <summary>是否支持独立探测硬编。</summary>
    public bool SupportsHardware { get; }
    /// <summary>是否可走当前原生 VAAPI 零拷贝通道。</summary>
    public bool SupportsZeroCopy { get; }
    /// <summary>是否可调整质量档位。</summary>
    public bool SupportsQuality => VideoCodec is "h264" or "hevc" or "vp9";

    /// <summary>允许的最小编码宽度。</summary>
    public int MinWidth => VideoCodec == "hevc" ? 16 : RequiresEvenDimensions ? 2 : 1;
    /// <summary>允许的最小编码高度。</summary>
    public int MinHeight => MinWidth;

    /// <summary>检查本次任务的手动覆盖值，避免无效组合进入编码器。</summary>
    public bool IsValidEncoding(string? encoder, bool includeAudio, int? qualityValue, string? speedPreset,
        int? videoBitrateKbps, int? audioBitrateKbps)
    {
        if (!SupportsQuality || speedPreset is not (null or "fast" or "medium" or "slow")
            || encoder == "vaapi" && speedPreset is not null
            || videoBitrateKbps is < 100 or > 200_000 || audioBitrateKbps is < 32 or > 320
            || audioBitrateKbps is not null && (!includeAudio || AudioCodec == "pcm_s16le")
            || videoBitrateKbps is not null && qualityValue is not null)
            return false;
        return VideoCodec == "vp9"
            ? qualityValue is not (< 0 or > 63)
            : qualityValue is not (< 1 or > 51);
    }

    /// <summary>编码格式与画布尺寸是否兼容。</summary>
    public bool SupportsDimensions(int width, int height) => width >= MinWidth && height >= MinHeight
        && (!RequiresEvenDimensions || (width % 2 == 0 && height % 2 == 0));

    /// <summary>匹配实际解码像素格式，ProRes 解码可返回 12 位数据。</summary>
    public bool MatchesPixelFormat(string? actual) => actual == PixelFormat
        || VideoCodec == "prores" && actual == "yuva444p12le";
}
