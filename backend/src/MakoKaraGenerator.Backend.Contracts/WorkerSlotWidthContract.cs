using System.Buffers.Binary;
using System.Text.Json;

namespace MakoKaraGenerator.Backend.Contracts;

/// <summary>单次批量槽位行宽测量。输入固定行顺序，回执按相同顺序返回小端 double 序列。</summary>
public static class WorkerSlotWidthContract
{
    public const string RequestKind = "slot-line-widths-v1";
    private const int MaximumLines = 20_000;

    private sealed record Selection(string BranchId, string[] LineIds);

    public static byte[] Encode(string branchId, string[] lineIds, ReadOnlyMemory<byte> source)
    {
        var selection = new Selection(branchId, lineIds);
        Validate(selection);
        byte[] header = JsonSerializer.SerializeToUtf8Bytes(selection, JsonSerializerOptions.Strict);
        if (source.IsEmpty || (long)sizeof(int) + header.Length + source.Length > WorkerProtocol.MaxPayloadBytes)
            throw new WorkerProtocolException("行宽测量输入超过预算。", "SlotWidthBudgetExceeded");
        var payload = new byte[sizeof(int) + header.Length + source.Length];
        BinaryPrimitives.WriteInt32LittleEndian(payload, header.Length);
        header.CopyTo(payload, sizeof(int));
        source.Span.CopyTo(payload.AsSpan(sizeof(int) + header.Length));
        return payload;
    }

    public static (string BranchId, string[] LineIds, ReadOnlyMemory<byte> Source) Decode(byte[] payload)
    {
        if (payload.Length is <= sizeof(int) or > WorkerProtocol.MaxPayloadBytes) throw Invalid();
        int size = BinaryPrimitives.ReadInt32LittleEndian(payload);
        if (size <= 0 || size >= payload.Length - sizeof(int)) throw Invalid();
        Selection selection;
        try
        {
            selection = JsonSerializer.Deserialize<Selection>(payload.AsSpan(sizeof(int), size), JsonSerializerOptions.Strict)
                ?? throw Invalid();
        }
        catch (JsonException) { throw Invalid(); }
        Validate(selection);
        return (selection.BranchId, selection.LineIds, payload.AsMemory(sizeof(int) + size));
    }

    private static void Validate(Selection selection)
    {
        if (string.IsNullOrWhiteSpace(selection.BranchId) || selection.LineIds is not { Length: > 0 and <= MaximumLines }
            || selection.LineIds.Any(string.IsNullOrWhiteSpace)
            || selection.LineIds.Distinct(StringComparer.Ordinal).Count() != selection.LineIds.Length)
            throw Invalid();
    }

    public static byte[] EncodeWidths(string[] lineIds, IReadOnlyDictionary<string, double> widths)
    {
        if (lineIds.Length != widths.Count || lineIds.Length is 0 or > MaximumLines) throw Invalid();
        var payload = new byte[lineIds.Length * sizeof(double)];
        for (int index = 0; index < lineIds.Length; index++)
        {
            if (!widths.TryGetValue(lineIds[index], out double value) || !double.IsFinite(value) || value < 0) throw Invalid();
            BinaryPrimitives.WriteDoubleLittleEndian(payload.AsSpan(index * sizeof(double)), value);
        }
        return payload;
    }

    public static IReadOnlyDictionary<string, double> DecodeWidths(string[] lineIds, byte[] payload)
    {
        if (lineIds.Length is 0 or > MaximumLines || payload.Length != lineIds.Length * sizeof(double)) throw Invalid();
        var result = new Dictionary<string, double>(lineIds.Length, StringComparer.Ordinal);
        for (int index = 0; index < lineIds.Length; index++)
        {
            double value = BinaryPrimitives.ReadDoubleLittleEndian(payload.AsSpan(index * sizeof(double)));
            if (!double.IsFinite(value) || value < 0 || !result.TryAdd(lineIds[index], value)) throw Invalid();
        }
        return result;
    }

    private static WorkerProtocolException Invalid() => new("槽位行宽测量数据无效。", "SlotWidthInvalid");
}
