using System.Buffers.Binary;
using System.Runtime.InteropServices;

namespace MakoKaraGenerator.Backend.Contracts;

/// <summary>
/// 48 kHz 单声道，每 960 样本一跳，单边 2048 点频谱。KAS2 块使用 Worker 的长度前缀，
/// 正文为魔数、请求和任务 GUID、输入和音源 SHA、载荷 SHA、起始跳号及连续小端 float 行。
/// 行数由块长推导，只有末块可不足 16 行。载荷摘要包含起始跳号。
/// </summary>
public static class WorkerSpectrumBlock
{
    public const string Kind = "task-audio-spectrum-block-v2";
    public const int RowValues = 1025 + 3;
    public const int RowsPerBlock = 16;
    private const int RowBytes = RowValues * sizeof(float);
    private const int HeaderBytes = 4 + 2 * 16 + 3 * 32;
    internal static ReadOnlySpan<byte> Magic => "KAS2"u8;

    public static WorkerMessage Create(WorkerMessage request, int first, IReadOnlyList<float[]> rows)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(rows);
        ValidateRange(first, rows.Count);
        byte[] payload = new byte[sizeof(int) + RowBytes * rows.Count];
        BinaryPrimitives.WriteInt32LittleEndian(payload, first);
        for (int i = 0; i < rows.Count; i++)
        {
            float[] row = rows[i];
            if (row is not { Length: RowValues }) throw Invalid();
            ValidateRow(row);
            Span<byte> target = payload.AsSpan(sizeof(int) + i * RowBytes, RowBytes);
            if (BitConverter.IsLittleEndian) MemoryMarshal.AsBytes(row.AsSpan()).CopyTo(target);
            else for (int j = 0; j < RowValues; j++) BinaryPrimitives.WriteSingleLittleEndian(target[(j * sizeof(float))..], row[j]);
        }
        return new(Kind, request.RequestId, request.InputSha256, payload, taskId: request.TaskId,
            sourceSha256: request.SourceSha256, outputSha256: WorkerProtocol.ComputeSha256(payload));
    }

    /// <summary>对已由 WorkerProtocol 校验摘要且已核对请求身份的块，按顺序交付临时行。</summary>
    public static int Consume(WorkerMessage message, int expectedFirst, Action<float[]> emit, CancellationToken token)
    {
        ArgumentNullException.ThrowIfNull(message);
        ArgumentNullException.ThrowIfNull(emit);
        if (message.Kind != Kind || !ValidSize(message.Payload.Length) ||
            BinaryPrimitives.ReadInt32LittleEndian(message.Payload) != expectedFirst) throw Invalid();
        int count = (message.Payload.Length - sizeof(int)) / RowBytes;
        ValidateRange(expectedFirst, count);
        for (int i = 0; i < count; i++)
        {
            if (token.IsCancellationRequested) break; // 继续排水，但不再交付给宿主。
            ReadOnlySpan<byte> source = message.Payload.AsSpan(sizeof(int) + i * RowBytes, RowBytes);
            float[] row = new float[RowValues];
            if (BitConverter.IsLittleEndian) source.CopyTo(MemoryMarshal.AsBytes(row.AsSpan()));
            else for (int j = 0; j < RowValues; j++) row[j] = BinaryPrimitives.ReadSingleLittleEndian(source[(j * sizeof(float))..]);
            ValidateRow(row);
            emit(row);
        }
        return expectedFirst + count;
    }

    internal static byte[] Encode(WorkerMessage message)
    {
        if (!ValidSize(message.Payload.Length) || !Guid.TryParseExact(message.RequestId, "N", out Guid request)
            || !Guid.TryParseExact(message.TaskId, "N", out Guid task)) throw Invalid();
        byte[] body = new byte[HeaderBytes + message.Payload.Length];
        Magic.CopyTo(body);
        request.TryWriteBytes(body.AsSpan(4, 16));
        task.TryWriteBytes(body.AsSpan(20, 16));
        WriteHash(message.InputSha256, body.AsSpan(36, 32));
        WriteHash(message.SourceSha256, body.AsSpan(68, 32));
        WriteHash(message.OutputSha256, body.AsSpan(100, 32));
        message.Payload.CopyTo(body, HeaderBytes);
        return body;
    }

    internal static WorkerMessage Decode(ReadOnlySpan<byte> body)
    {
        if (!ValidSize(body.Length - HeaderBytes)) throw Invalid();
        return new(Kind, new Guid(body.Slice(4, 16)).ToString("N"), Convert.ToHexStringLower(body.Slice(36, 32)),
            body[HeaderBytes..].ToArray(), taskId: new Guid(body.Slice(20, 16)).ToString("N"),
            sourceSha256: Convert.ToHexStringLower(body.Slice(68, 32)), outputSha256: Convert.ToHexStringLower(body.Slice(100, 32)));
    }

    private static void WriteHash(string? hash, Span<byte> target)
    {
        if (hash is not { Length: 64 } || Convert.FromHexString(hash, target, out _, out _) != System.Buffers.OperationStatus.Done)
            throw Invalid();
    }

    private static bool ValidSize(int size)
        => size is >= (sizeof(int) + RowBytes) and <= (sizeof(int) + RowsPerBlock * RowBytes) && (size - sizeof(int)) % RowBytes == 0;

    private static void ValidateRange(int first, int count)
    {
        if (count is < 1 or > RowsPerBlock || first < 0 || first % RowsPerBlock != 0 || first > WorkerAnalysisContract.MaximumPoints - count)
            throw Invalid();
    }

    private static void ValidateRow(ReadOnlySpan<float> row)
    {
        for (int i = 0; i < row.Length; i++)
            if (!float.IsFinite(row[i]) || row[i] < 0 && i != row.Length - 1) throw Invalid();
    }

    private static WorkerProtocolException Invalid() => new("频谱块格式、跳号、数值或预算无效。", "WorkerAnalysisProtocolInvalid");
}
