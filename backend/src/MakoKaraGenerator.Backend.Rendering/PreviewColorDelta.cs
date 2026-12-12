using System.Buffers.Binary;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Rendering;

/// <summary>Private runtime-open payload valid only after draining the immediately preceding GPU generation.</summary>
public static class PreviewColorDelta
{
    private static ReadOnlySpan<byte> Magic => "KCD1"u8;

    /// <summary>Distinguishes a continuation from a complete script envelope.</summary>
    public static bool IsDelta(ReadOnlySpan<byte> payload) => payload.StartsWith(Magic);

    /// <summary>Bind the edit to the prior session and canonical input bytes, and the next stream generation.</summary>
    public static byte[] Encode(Guid session, string hash, long generation, RgbaColor color)
    {
        byte[] bytes = new byte[64];
        Magic.CopyTo(bytes);
        session.TryWriteBytes(bytes.AsSpan(4));
        Convert.FromHexString(hash).CopyTo(bytes, 20);
        BinaryPrimitives.WriteInt64LittleEndian(bytes.AsSpan(52), generation);
        bytes[60] = color.Red; bytes[61] = color.Green; bytes[62] = color.Blue; bytes[63] = color.Alpha;
        return bytes;
    }

    /// <summary>Reject stale or foreign edits before deriving any replacement input.</summary>
    public static RgbaColor Decode(ReadOnlySpan<byte> payload, Guid session, string hash, long generation)
    {
        if (payload.Length != 64 || !IsDelta(payload) || session == Guid.Empty || new Guid(payload[4..20]) != session ||
            Convert.ToHexStringLower(payload[20..52]) != hash || generation < 2 ||
            BinaryPrimitives.ReadInt64LittleEndian(payload[52..]) != generation)
            throw new WorkerProtocolException("Invalid preview input basis.", "WorkerPackageSessionConflict");
        return new(payload[60], payload[61], payload[62], payload[63]);
    }
}
