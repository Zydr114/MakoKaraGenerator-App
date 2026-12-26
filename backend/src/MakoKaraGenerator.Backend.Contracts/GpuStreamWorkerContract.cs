using System.Buffers.Binary;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

/// <summary>已打开的固定 Runtime 会话上使用的私有 GPU 流消息，不是 HTTP 合同。</summary>
public static class GpuStreamWorkerContract
{
    /// <summary>建立同设备池和本机通道。</summary>
    public const string OpenKind = "gpu-stream-open-v1";
    /// <summary>池实际分配和进程身份。</summary>
    public const string OpenResultKind = "gpu-stream-open-result-v1";
    /// <summary>在保留活跃池和通道的前提下热替换输入快照。</summary>
    public const string UpdateInputKind = "gpu-stream-update-input-v1";
    /// <summary>热替换输入后的活跃代次身份。</summary>
    public const string UpdateInputResultKind = "gpu-stream-update-input-result-v1";
    /// <summary>停止生产并排空消费者。</summary>
    public const string CloseKind = "gpu-stream-close-v1";
    /// <summary>已停止且池已排空。</summary>
    public const string CloseResultKind = "gpu-stream-close-result-v1";
    /// <summary>读取 Worker 的权威流状态。</summary>
    public const string ReadKind = "gpu-stream-read-v1";
    /// <summary>Worker 当前流状态。</summary>
    public const string ReadResultKind = "gpu-stream-read-result-v1";
    /// <summary>私有消息字节上限。</summary>
    public const int MaximumBytes = 16 * 1024;
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    { UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow, MaxDepth = 8 };

    /// <summary>编码有界私有 GPU 流消息。</summary>
    public static byte[] Encode<T>(T value)
    {
        ArgumentNullException.ThrowIfNull(value);
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(value, Options);
        if (bytes.Length is 0 or > MaximumBytes) throw Invalid();
        return bytes;
    }

    /// <summary>解码有界私有 GPU 流消息；重复字段和未知字段均被拒绝。</summary>
    public static T Decode<T>(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length is 0 or > MaximumBytes) throw Invalid();
        try
        {
            using JsonDocument document = JsonDocument.Parse(bytes.ToArray(), new JsonDocumentOptions { MaxDepth = 8 });
            ValidateUnique(document.RootElement);
            return JsonSerializer.Deserialize<T>(bytes, Options) ?? throw Invalid();
        }
        catch (JsonException) { throw Invalid(); }
    }

    private static void ValidateUnique(JsonElement value)
    {
        if (value.ValueKind == JsonValueKind.Object)
        {
            HashSet<string> names = new(StringComparer.OrdinalIgnoreCase);
            foreach (JsonProperty property in value.EnumerateObject())
            {
                if (!names.Add(property.Name)) throw Invalid();
                ValidateUnique(property.Value);
            }
        }
        else if (value.ValueKind == JsonValueKind.Array)
            foreach (JsonElement item in value.EnumerateArray()) ValidateUnique(item);
    }

    /// <summary>编码热替换输入载荷：[uint32 headerLen][utf8 headerJson][snapshotBytes]。</summary>
    public static byte[] EncodeUpdateInput(GpuStreamWorkerUpdateInput header, ReadOnlySpan<byte> snapshotBytes)
    {
        ArgumentNullException.ThrowIfNull(header);
        if (snapshotBytes.Length is 0 or > StaticRenderWorkerContract.MaximumSnapshotBytes)
            throw Invalid();
        byte[] headerBytes = Encode(header);
        byte[] result = new byte[4 + headerBytes.Length + snapshotBytes.Length];
        BinaryPrimitives.WriteInt32LittleEndian(result.AsSpan(0, 4), headerBytes.Length);
        headerBytes.CopyTo(result.AsSpan(4));
        snapshotBytes.CopyTo(result.AsSpan(4 + headerBytes.Length));
        return result;
    }

    /// <summary>解码热替换输入载荷。</summary>
    public static (GpuStreamWorkerUpdateInput Header, byte[] SnapshotBytes) DecodeUpdateInput(ReadOnlySpan<byte> payload)
    {
        if (payload.Length < 5) throw Invalid();
        int headerLength = BinaryPrimitives.ReadInt32LittleEndian(payload[..4]);
        if (headerLength is <= 0 or > MaximumBytes || payload.Length <= 4 + headerLength)
            throw Invalid();
        int snapshotLength = payload.Length - 4 - headerLength;
        if (snapshotLength > StaticRenderWorkerContract.MaximumSnapshotBytes)
            throw Invalid();
        GpuStreamWorkerUpdateInput header = Decode<GpuStreamWorkerUpdateInput>(payload.Slice(4, headerLength));
        return (header, payload.Slice(4 + headerLength).ToArray());
    }

    private static WorkerProtocolException Invalid() => new("GPU 流私有消息无效。", "WorkerGpuStreamProtocolInvalid");
}

/// <summary>可选的物理 GPU 选卡提示（供同卡零拷贝模式使用，SHM 模式下为空）。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record PreferredGpuDeviceWorkerDto(
    uint? VendorId = null,
    uint? DeviceId = null,
    uint? DrmRenderMajor = null,
    uint? DrmRenderMinor = null,
    string? DeviceLuidHex = null,
    ulong? MetalRegistryId = null);

/// <summary>固定 Runtime 会话打开后，由 Host 发送的连续预览流初始化请求。</summary>
/// <remarks>BrokerPath 和 Handshake 是私有数据，禁止日志或公开响应。</remarks>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record GpuStreamWorkerOpen(string StreamId, string HostInstanceId, string InputGeneration,
    int Width, int Height, bool TransparentBackground, ulong MaximumAllocationBytes, int ExpectedMainPid,
    string BrokerPath, string Handshake,
    string? Transport = null,
    string? BackendApi = null,
    string? PixelFormat = null,
    uint StrideBytes = 0,
    PreferredGpuDeviceWorkerDto? PreferredGpuDevice = null,
    string? ShmToken = null);

/// <summary>只有真实分配成功后返回池身份和实际预算使用。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record GpuStreamWorkerOpened(string StreamId, string ProducerEpoch, string PoolGeneration,
    int Width, int Height, int SlotCount, ulong AllocationBytes, int WorkerPid,
    uint VendorId, uint DeviceId, uint DrmRenderMajor, uint DrmRenderMinor, string DeviceUuid,
    GpuWorkerBindingProof? WarmupBinding = null,
    string Transport = "dma-buf",
    string BackendApi = "vulkan",
    string PixelFormat = "bgra8888",
    uint StrideBytes = 0,
    string? ShmResourceName = null);

/// <summary>热替换活跃连续预览流输入的请求头（不拆池、不断原生通道）。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record GpuStreamWorkerUpdateInput(
    string StreamId,
    string HostInstanceId,
    string ProducerEpoch,
    string PreviousInputGeneration,
    string NextInputGeneration,
    Guid NextSessionId,
    string NextSourceSha256,
    bool TransparentBackground,
    bool GraphPixelChecks);

/// <summary>热替换输入完成后的活跃池与代次身份。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record GpuStreamWorkerUpdated(
    string StreamId,
    string ProducerEpoch,
    string PoolGeneration,
    string InputGeneration,
    int WorkerPid);

/// <summary>关闭请求不暗示消费者已完成。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record GpuStreamWorkerClose(string StreamId, string ProducerEpoch, string InputGeneration);

/// <summary>Worker 确认停止且租约已全部排空。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record GpuStreamWorkerClosed(string StreamId, string ProducerEpoch, bool Drained);

/// <summary>读取绑定的 Worker 代次。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record GpuStreamWorkerRead(string StreamId, string ProducerEpoch, string InputGeneration);

/// <summary>Worker 观察到的播放及排空状态。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record GpuStreamWorkerState(string State, long? LastAppliedControlSeq, string TimelineEpoch,
    string TimelineResetId, string Mode, long? EffectiveMediaTimeUs, string? FailureCode, bool Drained,
    GpuStreamDiagnosticSummary? Diagnostics = null);

/// <summary>受限的渲染诊断摘要。</summary>
public sealed record GpuStreamDiagnosticSummary(int Total, int WarningCount, int ErrorCount, bool Truncated,
    GpuStreamDiagnosticItem[] Items);

/// <summary>单条受限渲染诊断。</summary>
public sealed record GpuStreamDiagnosticItem(string Severity, string Code, string Message, string? SourceId, string? Stage);
