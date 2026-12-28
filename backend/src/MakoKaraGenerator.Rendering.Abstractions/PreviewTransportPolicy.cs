namespace MakoKaraGenerator.Rendering;

/// <summary>服务端能力宣告、开流和 Worker 设备预热共用的传输选择规则。</summary>
public static class PreviewTransportPolicy
{
    /// <summary>仅解析用户强制覆写。显式 DMA-BUF 需要调用方校验设备及平台支持。</summary>
    public static PreviewTransportKind? ReadEnvironmentOverride(string? rawValue = null)
    {
        string? configured = rawValue ?? Environment.GetEnvironmentVariable("MAKO_PREVIEW_TRANSPORT");
        return string.IsNullOrWhiteSpace(configured) ? null : PreviewWireConventions.ParseTransport(configured.Trim());
    }

    /// <summary>无显式选择时 CPU 固定使用 SHM，Linux GPU 可按桌面多卡兼容偏好使用 SHM。</summary>
    public static PreviewTransportKind ResolveDefault(string backendApi)
    {
        if (!OperatingSystem.IsLinux() || backendApi.Equals(PreviewWireConventions.ApiCpu, StringComparison.OrdinalIgnoreCase))
            return PreviewTransportKind.Shm;

        string? preference = Environment.GetEnvironmentVariable("MAKO_PREVIEW_TRANSPORT_PREFERENCE");
        return string.Equals(preference?.Trim(), "shm", StringComparison.OrdinalIgnoreCase)
            ? PreviewTransportKind.Shm : PreviewTransportKind.DmaBuf;
    }
}
