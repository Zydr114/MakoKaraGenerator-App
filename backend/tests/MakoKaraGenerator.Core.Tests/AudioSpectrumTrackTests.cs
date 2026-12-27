using System.Buffers.Binary;
using System.Security.Cryptography;
using MakoKaraGenerator.Core.Media;

namespace MakoKaraGenerator.Core.Tests;

public sealed class AudioSpectrumTrackTests
{
    private static readonly string Source = new('a', 64);
    private static readonly string Pcm = new('b', 64);
    private const int Bins = AudioSpectrumTrack.BinCount;

    [Fact]
    public void WholeFileIdentityAndHalfOpenLookupIncludeTheShortFinalHop()
    {
        using var output = new WriteOnlyBuffer();
        var amplitudes = new float[AudioSpectrumTrack.RowValues];
        amplitudes[Bins - 1] = 1.25f;
        amplitudes[Bins] = .5f;
        amplitudes[Bins + 1] = 1;
        amplitudes[Bins + 2] = -.75f;
        string digest;
        using (var writer = new AudioSpectrumTrackWriter(output, Source))
        {
            writer.Append(amplitudes);
            amplitudes[0] = 2.5f;
            writer.Append(amplitudes);
            digest = writer.Complete(Pcm, 961);
            Assert.Throws<InvalidOperationException>(() => writer.Append(amplitudes));
            Assert.Throws<InvalidOperationException>(() => writer.Complete(Pcm, 961));
        }
        Assert.True(output.CanWrite);
        byte[] file = output.ToArray();
        Assert.Equal(128 + 2 * 4112 + 80, file.Length);
        Assert.Equal(1.25f, BinaryPrimitives.ReadSingleLittleEndian(file.AsSpan(128 + 4096)));
        Assert.Equal(2.5f, BinaryPrimitives.ReadSingleLittleEndian(file.AsSpan(128 + 4112)));
        Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(file)), digest);
        Assert.Equal(SHA256.HashData(file.AsSpan(..^32)), file[^32..]);

        var input = new MemoryStream(file, false) { Position = file.Length };
        using var track = AudioSpectrumTrack.Open(input, Source, digest);
        Assert.Equal(digest, track.Digest);
        Assert.Equal(Source, track.SourceHash);
        Assert.Equal(Pcm, track.PcmHash);
        Assert.Equal(2, track.HopCount);
        Assert.Equal(961, track.SampleCount);
        Assert.Equal((.5f, 1f, -.75f), track.ReadPcm(1));
        Assert.Equal(20_021, track.DurationUs);
        var result = new float[Bins + 1];
        result[^1] = 99;
        foreach (var time in new long[] { 20_020, 0, 19_999, 20_000, 19_999 })
        {
            Assert.True(track.TryReadAt(time, result));
            Assert.Equal(time < 20_000 ? 0 : 2.5f, result[0]);
            Assert.Equal(1.25f, result[Bins - 1]);
            Assert.Equal(99, result[^1]);
        }
        result[0] = 42;
        Assert.False(track.TryReadAt(-1, result));
        Assert.False(track.TryReadAt(20_021, result));
        Assert.False(track.TryReadAt(long.MaxValue, result));
        Assert.Equal(42, result[0]);
        Assert.Throws<ArgumentOutOfRangeException>(() => track.ReadHop(-1, result));
        Assert.Throws<ArgumentOutOfRangeException>(() => track.ReadHop(2, result));
        Assert.Throws<ArgumentException>(() => track.ReadHop(0, new float[Bins - 1]));
        track.Dispose();
        Assert.False(input.CanRead);
        Assert.Throws<ObjectDisposedException>(() => track.ReadHop(0, result));
    }

    [Fact]
    public void ChunkedValidationAndConcurrentSeeksUseIndependentOffsets()
    {
        byte[] file = Encode(40);
        var input = new FragmentedStream(file);
        using var track = AudioSpectrumTrack.Open(input, Source);
        Assert.InRange(input.LargestRequest, 4112, 65536);
        Parallel.For(0, 256, i =>
        {
            int index = (i * 13) % 40;
            var bins = new float[Bins];
            track.ReadHop(index, bins);
            Assert.Equal(index, bins[0]);
            Assert.Equal(index + .5f, bins[^1]);
        });
    }

    [Fact]
    public void TruncationExtraBytesCorruptionAndWrongIdentityAreRejectedAndInputIsClosed()
    {
        byte[] file = Encode(2);
        Reject([]);
        Reject(file[..^1]);
        Reject(file[..^4112]);
        Reject([.. file, 0]);
        Reject(file, source: Pcm);
        Reject(file, expected: Pcm);
        foreach (int offset in new[] { 128, file.Length - 80, file.Length - 1 })
        {
            byte[] copy = [.. file];
            copy[offset] ^= 1;
            Reject(copy);
        }
        var oversized = new ReportedLengthStream(file, AudioSpectrumTrack.MaximumBytes + 4112L);
        Assert.Throws<InvalidDataException>(() => AudioSpectrumTrack.Open(oversized, Source));
        Assert.False(oversized.CanRead);
        var shortRead = new ReportedLengthStream(file[..^4], file.Length);
        Assert.Throws<InvalidDataException>(() => AudioSpectrumTrack.Open(shortRead, Source));
    }

    [Fact]
    public void ARecomputedChecksumDoesNotAdmitUnknownFieldsOrInconsistentCounts()
    {
        byte[] file = Encode(2);
        // magic、版本、采样率、跳长、窗长、频点数、保留位、源、档案、跳数和尾部保留位。
        foreach (int offset in new[] { 0, 8, 12, 16, 20, 24, 31, 32, 64, 127, file.Length - 40, file.Length - 33 })
        {
            byte[] copy = [.. file];
            copy[offset] ^= 1;
            RecomputeChecksum(copy);
            Reject(copy);
        }
        foreach (long samples in new[] { long.MinValue, 0, 960, 1921, long.MaxValue })
        {
            BinaryPrimitives.WriteInt64LittleEndian(file.AsSpan(^48), samples);
            RecomputeChecksum(file);
            Reject(file);
        }
    }

    [Theory]
    [InlineData(float.NaN)]
    [InlineData(float.PositiveInfinity)]
    [InlineData(float.NegativeInfinity)]
    [InlineData(-0.25f)]
    public void NonFiniteOrNegativeAmplitudesFailInBothDirections(float amplitude)
    {
        byte[] file = Encode(17);
        BinaryPrimitives.WriteSingleLittleEndian(file.AsSpan(^96), amplitude);
        RecomputeChecksum(file);
        Reject(file);

        using var output = new MemoryStream();
        using var writer = new AudioSpectrumTrackWriter(output, Source);
        var bins = new float[AudioSpectrumTrack.RowValues];
        bins[Bins - 1] = amplitude;
        Assert.Throws<ArgumentException>(() => writer.Append(bins));
        Assert.Throws<InvalidOperationException>(() => writer.Complete(Pcm, 1));
    }

    [Fact]
    public void CancellationAtChunkBoundaryOrBeforeSealingDoesNotPublishATrack()
    {
        using var cancellation = new CancellationTokenSource();
        var input = new FragmentedStream(Encode(40), cancellation);
        Assert.Throws<OperationCanceledException>(() => AudioSpectrumTrack.Open(input, Source, cancellationToken: cancellation.Token));
        Assert.False(input.CanRead);
        Assert.True(input.BytesRead < 100_000);

        using var output = new MemoryStream();
        using var writer = new AudioSpectrumTrackWriter(output, Source);
        writer.Append(new float[AudioSpectrumTrack.RowValues]);
        Assert.Throws<OperationCanceledException>(() => writer.Complete(Pcm, 960, cancellation.Token));
        Assert.Throws<InvalidOperationException>(() => writer.Complete(Pcm, 960));
        Reject(output.ToArray());
    }

    [Fact]
    public void AFailedWriteCannotBeSealedEvenWhenPositionStillMatchesTheLastGoodHop()
    {
        using var output = new WriteOnlyBuffer();
        using var writer = new AudioSpectrumTrackWriter(output, Source);
        writer.Append(new float[AudioSpectrumTrack.RowValues]);
        output.Fail = true;
        Assert.Throws<IOException>(() => writer.Append(new float[AudioSpectrumTrack.RowValues]));
        output.Fail = false;
        Assert.Throws<InvalidOperationException>(() => writer.Complete(Pcm, 960));
        Reject(output.ToArray());
    }

    [Fact]
    public void OnlyValidSourcesAndCorrectlySizedHopsCanBeSealed()
    {
        using var output = new MemoryStream();
        Assert.Throws<ArgumentException>(() => new AudioSpectrumTrackWriter(output, new string('A', 64)));
        using var writer = new AudioSpectrumTrackWriter(output, Source);
        Assert.Throws<ArgumentException>(() => new AudioSpectrumTrackWriter(output, Source));
        Assert.Throws<ArgumentException>(() => writer.Append(new float[Bins - 1]));
        foreach (long count in new[] { 0L, 961L, long.MaxValue })
        {
            using var data = new MemoryStream();
            using var invalid = new AudioSpectrumTrackWriter(data, Source);
            invalid.Append(new float[AudioSpectrumTrack.RowValues]);
            Assert.Throws<InvalidDataException>(() => invalid.Complete(Pcm, count));
        }
    }

    private static byte[] Encode(int hops)
    {
        using var output = new MemoryStream();
        using var writer = new AudioSpectrumTrackWriter(output, Source);
        var bins = new float[AudioSpectrumTrack.RowValues];
        for (int i = 0; i < hops; i++)
        {
            bins[0] = i;
            bins[Bins - 1] = i + .5f;
            writer.Append(bins);
        }
        writer.Complete(Pcm, hops * 960);
        return output.ToArray();
    }

    private static void Reject(byte[] file, string? source = null, string? expected = null)
    {
        var input = new MemoryStream(file, false);
        Assert.Throws<InvalidDataException>(() => AudioSpectrumTrack.Open(input, source ?? Source, expected));
        Assert.False(input.CanRead);
    }

    private static void RecomputeChecksum(byte[] file) => SHA256.HashData(file.AsSpan(..^32), file.AsSpan(^32));

    private sealed class WriteOnlyBuffer : MemoryStream
    {
        public bool Fail { get; set; }
        public override bool CanRead => false;
        public override void Write(ReadOnlySpan<byte> buffer)
        {
            if (Fail) throw new IOException("模拟写入错误");
            base.Write(buffer);
        }
    }

    private sealed class ReportedLengthStream(byte[] file, long length) : MemoryStream(file, false)
    {
        public override long Length => length;
    }

    private sealed class FragmentedStream(byte[] file, CancellationTokenSource? cancellation = null) : MemoryStream(file, false)
    {
        public int LargestRequest { get; private set; }
        public int BytesRead { get; private set; }

        public override int Read(Span<byte> buffer)
        {
            LargestRequest = Math.Max(LargestRequest, buffer.Length);
            int read = base.Read(buffer[..Math.Min(buffer.Length, 193)]);
            BytesRead += read;
            if (BytesRead > 50_000) cancellation?.Cancel();
            return read;
        }
    }
}
