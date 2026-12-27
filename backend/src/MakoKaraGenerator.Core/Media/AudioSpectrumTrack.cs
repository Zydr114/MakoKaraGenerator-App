using System.Buffers;
using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Core.Media;

/// <summary>经完整校验的离线单侧线性幅值谱。所有跳以音轨起点为原点，最后一跳仅覆盖真实采样。</summary>
public sealed class AudioSpectrumTrack : IDisposable
{
    /// <summary>含直流与 Nyquist 的单侧频点数。</summary>
    public const int BinCount = 1025;
    /// <summary>每跳的频谱、RMS、绝对峰值和有符号首样本。</summary>
    public const int RowValues = BinCount + 3;
    /// <summary>文件与缓存共用的算法、网格和幅值编码身份。</summary>
    public const string Profile = "mako-spectrum-v2-48000-hop960-fft2048-centered-hann-onesided-linear-f32le";
    /// <summary>最多十五分钟。</summary>
    public const int MaximumHops = 45_000;
    /// <summary>包括头部和校验尾的完整文件上限。</summary>
    public const int MaximumBytes = HeaderBytes + MaximumHops * HopBytes + FooterBytes;

    // v2 固定小端。头：magic、版本、采样率、步长、窗长、频点数、保留 4 B、源 SHA256、档案 SHA256、保留 32 B。
    // 随后逐跳紧密排列。尾：PCM SHA256、Int64 样本数、Int32 跳数、保留 4 B、前面所有字节的 SHA256。
    // 样本数后置使只写流无需回填。整文件摘要还覆盖校验尾本身，供外部内容寻址。
    internal const int HeaderBytes = 128;
    internal const int HopBytes = RowValues * sizeof(float);
    internal const int FooterBytes = 80;
    private readonly Lock _gate = new();
    private readonly Stream _stream;
    private bool _disposed;

    private AudioSpectrumTrack(Stream stream, string sourceHash, string pcmHash, long sampleCount, int hopCount, string digest)
    {
        _stream = stream;
        SourceHash = sourceHash;
        PcmHash = pcmHash;
        SampleCount = sampleCount;
        DurationUs = AudioAnalysisProfile.DurationUs(sampleCount);
        HopCount = hopCount;
        Digest = digest;
    }

    /// <summary>整文件小写 SHA256。</summary>
    public string Digest { get; }
    /// <summary>输入媒体小写 SHA256。</summary>
    public string SourceHash { get; }
    /// <summary>真实解码的单声道 float32 小端 PCM 的小写 SHA256。</summary>
    public string PcmHash { get; }
    /// <summary>不含补零的真实采样数。</summary>
    public long SampleCount { get; }
    /// <summary>向上取整的半开时长。</summary>
    public long DurationUs { get; }
    /// <summary>实际分析跳数。</summary>
    public int HopCount { get; }

    internal static void WriteHeader(Span<byte> header, string sourceHash)
    {
        header.Clear();
        "MKSPECT2"u8.CopyTo(header);
        BinaryPrimitives.WriteInt32LittleEndian(header[8..], 2);
        BinaryPrimitives.WriteInt32LittleEndian(header[12..], AudioAnalysisProfile.SampleRate);
        BinaryPrimitives.WriteInt32LittleEndian(header[16..], AudioAnalysisProfile.HopSamples);
        BinaryPrimitives.WriteInt32LittleEndian(header[20..], 2048);
        BinaryPrimitives.WriteInt32LittleEndian(header[24..], BinCount);
        Convert.FromHexString(sourceHash).CopyTo(header[32..]);
        SHA256.HashData(Encoding.ASCII.GetBytes(Profile), header[64..96]);
    }

    internal static bool MatchesSampleCount(long samples, int hops) =>
        samples > (long)(hops - 1) * AudioAnalysisProfile.HopSamples && samples <= (long)hops * AudioAnalysisProfile.HopSamples;

    /// <summary>接管独占、内容固定的可寻址输入流。从头分块验证，失败或取消时亦关闭流。</summary>
    public static AudioSpectrumTrack Open(Stream stream, string sourceHash, string? expectedDigest = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(stream);
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            MediaFileRevision.ValidateHash(sourceHash);
            if (expectedDigest is not null) MediaFileRevision.ValidateHash(expectedDigest);
            if (!stream.CanRead || !stream.CanSeek)
                throw new ArgumentException("频谱输入必须可读且可寻址。", nameof(stream));
            long length = stream.Length;
            if (length is < HeaderBytes + HopBytes + FooterBytes or > MaximumBytes
                || (length - HeaderBytes - FooterBytes) % HopBytes != 0)
                throw new InvalidDataException("频谱轨长度不完整或超出限制。");

            stream.Position = 0;
            Span<byte> header = stackalloc byte[HeaderBytes];
            Span<byte> canonical = stackalloc byte[HeaderBytes];
            stream.ReadExactly(header);
            WriteHeader(canonical, sourceHash);
            if (!header.SequenceEqual(canonical))
                throw new InvalidDataException("频谱轨头部、算法或音频身份不匹配。");

            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            hash.AppendData(header);
            int payloadBytes = (int)length - HeaderBytes - FooterBytes;
            int hops = payloadBytes / HopBytes;
            ValidatePayload(stream, hash, payloadBytes, cancellationToken);
            Span<byte> footer = stackalloc byte[FooterBytes];
            stream.ReadExactly(footer);
            long samples = BinaryPrimitives.ReadInt64LittleEndian(footer[32..]);
            if (BinaryPrimitives.ReadInt32LittleEndian(footer[40..]) != hops
                || !MatchesSampleCount(samples, hops) || BinaryPrimitives.ReadInt32LittleEndian(footer[44..]) != 0
                || stream.Length != length)
                throw new InvalidDataException("频谱轨尾部、采样数或跳数不合法。");
            hash.AppendData(footer[..48]);
            if (!footer[48..].SequenceEqual(hash.GetCurrentHash()))
                throw new InvalidDataException("频谱轨内容校验失败。");
            hash.AppendData(footer[48..]);
            string digest = Convert.ToHexStringLower(hash.GetHashAndReset());
            if (expectedDigest is not null && digest != expectedDigest)
                throw new InvalidDataException("频谱轨整文件摘要不匹配。");
            cancellationToken.ThrowIfCancellationRequested();
            return new(stream, sourceHash, Convert.ToHexStringLower(footer[..32]), samples, hops, digest);
        }
        catch (EndOfStreamException error)
        {
            stream.Dispose();
            throw new InvalidDataException("频谱轨被截断。", error);
        }
        catch
        {
            stream.Dispose();
            throw;
        }
    }

    private static void ValidatePayload(Stream stream, IncrementalHash hash, int remaining, CancellationToken token)
    {
        const int blockBytes = 15 * HopBytes;
        byte[] buffer = ArrayPool<byte>.Shared.Rent(blockBytes);
        try
        {
            while (remaining > 0)
            {
                token.ThrowIfCancellationRequested();
                Span<byte> block = buffer.AsSpan(0, Math.Min(remaining, blockBytes));
                stream.ReadExactly(block);
                hash.AppendData(block);
                for (int i = 0; i < block.Length; i += sizeof(float))
                {
                    float amplitude = BinaryPrimitives.ReadSingleLittleEndian(block[i..]);
                    if (!float.IsFinite(amplitude) || amplitude < 0 && i % HopBytes != HopBytes - sizeof(float))
                        throw new InvalidDataException("频谱轨含非有限或负幅值。");
                }
                remaining -= block.Length;
            }
        }
        finally { ArrayPool<byte>.Shared.Return(buffer); }
    }

    /// <summary>线程安全地读取指定跳，仅写入目标的前 BinCount 项。</summary>
    public void ReadHop(int index, Span<float> destination)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(index);
        ArgumentOutOfRangeException.ThrowIfGreaterThanOrEqual(index, HopCount);
        if (destination.Length < BinCount) throw new ArgumentException("频谱目标空间不足。", nameof(destination));
        Span<byte> bytes = stackalloc byte[HopBytes];
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            _stream.Position = HeaderBytes + index * HopBytes;
            _stream.ReadExactly(bytes);
        }
        for (int i = 0; i < BinCount; i++)
            destination[i] = BinaryPrimitives.ReadSingleLittleEndian(bytes[(i * sizeof(float))..]);
    }

    /// <summary>按同一 20 ms 时间网格直接读取 PCM 统计，不必读入整行频谱。</summary>
    public (float Rms, float Peak, float Waveform) ReadPcm(int index)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(index);
        ArgumentOutOfRangeException.ThrowIfGreaterThanOrEqual(index, HopCount);
        Span<byte> bytes = stackalloc byte[3 * sizeof(float)];
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            _stream.Position = HeaderBytes + (index + 1) * HopBytes - bytes.Length;
            _stream.ReadExactly(bytes);
        }
        return (BinaryPrimitives.ReadSingleLittleEndian(bytes), BinaryPrimitives.ReadSingleLittleEndian(bytes[4..]),
            BinaryPrimitives.ReadSingleLittleEndian(bytes[8..]));
    }

    /// <summary>在 [0, DurationUs) 内读取左侧跳，越界返回 false 且不写入目标。</summary>
    public bool TryReadAt(long timeUs, Span<float> destination)
    {
        if (timeUs < 0 || timeUs >= DurationUs) return false;
        ReadHop((int)(timeUs / AudioAnalysisProfile.HopUs), destination);
        return true;
    }

    /// <summary>关闭本轨拥有的输入流。</summary>
    public void Dispose()
    {
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            _stream.Dispose();
        }
    }
}

/// <summary>按时间顺序写入候选频谱轨。调用方独占并管理输出流，仅在 Complete 成功后发布。</summary>
public sealed class AudioSpectrumTrackWriter : IDisposable
{
    private readonly Stream _stream;
    private readonly IncrementalHash _hash;
    private int _hops;
    private bool _closed;

    /// <summary>从空流开始，写入固定头部。支持只写流。</summary>
    public AudioSpectrumTrackWriter(Stream stream, string sourceHash)
    {
        ArgumentNullException.ThrowIfNull(stream);
        MediaFileRevision.ValidateHash(sourceHash);
        if (!stream.CanWrite || !stream.CanSeek || stream.Length != 0 || stream.Position != 0)
            throw new ArgumentException("频谱输出必须是定位于起点的空白可写可寻址流。", nameof(stream));
        _stream = stream;
        Span<byte> header = stackalloc byte[AudioSpectrumTrack.HeaderBytes];
        AudioSpectrumTrack.WriteHeader(header, sourceHash);
        _stream.Write(header);
        _hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        _hash.AppendData(header);
    }

    /// <summary>写入一跳线性幅值和三个 PCM 统计值。</summary>
    public void Append(ReadOnlySpan<float> bins)
    {
        BeginWrite();
        if (_hops >= AudioSpectrumTrack.MaximumHops) throw new InvalidDataException("频谱轨超过最大跳数。");
        if (bins.Length != AudioSpectrumTrack.RowValues) throw new ArgumentException("频点数不匹配。", nameof(bins));
        Span<byte> bytes = stackalloc byte[AudioSpectrumTrack.HopBytes];
        for (int i = 0; i < bins.Length; i++)
        {
            if (!float.IsFinite(bins[i]) || bins[i] < 0 && i != bins.Length - 1)
                throw new ArgumentException("频谱幅值必须有限且非负。", nameof(bins));
            BinaryPrimitives.WriteSingleLittleEndian(bytes[(i * sizeof(float))..], bins[i]);
        }

        _stream.Write(bytes);
        _hash.AppendData(bytes);
        _hops++;
        _closed = false;
    }

    /// <summary>校验真实采样覆盖，写入校验尾并返回整文件小写 SHA256。流保持打开。</summary>
    public string Complete(string pcmHash, long sampleCount, CancellationToken cancellationToken = default)
    {
        BeginWrite();
        cancellationToken.ThrowIfCancellationRequested();
        MediaFileRevision.ValidateHash(pcmHash);
        if (_hops == 0 || !AudioSpectrumTrack.MatchesSampleCount(sampleCount, _hops))
            throw new InvalidDataException("频谱跳数与真实采样数不一致。");
        int payloadEnd = AudioSpectrumTrack.HeaderBytes + _hops * AudioSpectrumTrack.HopBytes;
        if (_stream.Position != payloadEnd || _stream.Length != payloadEnd)
            throw new InvalidDataException("频谱输出流已被外部改动。");

        Span<byte> footer = stackalloc byte[AudioSpectrumTrack.FooterBytes];
        footer.Clear();
        Convert.FromHexString(pcmHash).CopyTo(footer);
        BinaryPrimitives.WriteInt64LittleEndian(footer[32..], sampleCount);
        BinaryPrimitives.WriteInt32LittleEndian(footer[40..], _hops);
        _hash.AppendData(footer[..48]);
        _hash.GetCurrentHash(footer[48..]);
        _hash.AppendData(footer[48..]);
        _stream.Write(footer);
        _stream.Flush();
        cancellationToken.ThrowIfCancellationRequested();
        return Convert.ToHexStringLower(_hash.GetHashAndReset());
    }

    // 流可能写入部分字节后才抛错，仅成功追加一整跳后允许继续。
    private void BeginWrite()
    {
        if (_closed) throw new InvalidOperationException("频谱轨写入已结束或失败。");
        _closed = true;
    }

    /// <summary>释放增量摘要，不关闭外部流。</summary>
    public void Dispose()
    {
        _closed = true;
        _hash.Dispose();
    }
}
