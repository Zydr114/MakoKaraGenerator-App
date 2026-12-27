using System.Security.Cryptography;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class BackendAudioSpectrumCacheTests
{
    [Fact]
    public async Task 真实Worker写入后按源身份共享缓存并支持倒序与重复读取()
    {
        using TemporaryDirectory temp = new();
        var grant = CreateGrant(temp, "one.wav", 1500);
        var copy = CreateGrant(temp, "copy.wav", 1500);
        int runs = 0;
        var progress = new OnProgress(value => { if (value.Stage == "prepared") runs++; });
        using var cache = new BackendAudioSpectrumCache(temp.Path, Executor());
        var first = cache.AcquireAsync(grant, progress);
        var second = cache.AcquireAsync(copy, progress);
        using var a = await first;
        using var b = await second;
        Assert.Equal(1, runs);
        Assert.Equal(a.Path, b.Path);
        Assert.Equal(a.Digest, b.Digest);
        Assert.Equal(grant.Sha256, a.SourceHash);
        using var track = AudioSpectrumTrack.Open(File.OpenRead(a.Path), a.SourceHash, a.Digest);
        Assert.Equal(a.PcmHash, track.PcmHash);
        Assert.Equal(a.SampleCount, track.SampleCount);
        Assert.Equal(48_001L, track.SampleCount);
        Assert.Equal(51, track.HopCount);
        float[] bins = new float[AudioSpectrumTrack.BinCount];
        Assert.True(track.TryReadAt(999_999, bins));
        Assert.True(track.TryReadAt(123_456, bins));
        float[] reference = (float[])bins.Clone();
        Assert.InRange(reference[64], .4999f, .5001f);
        Assert.True(track.TryReadAt(0, bins));
        Assert.True(track.TryReadAt(123_456, bins));
        Assert.Equal(reference, bins);
        Assert.False(track.TryReadAt(track.DurationUs, bins));
        Assert.Empty(Directory.GetFiles(temp.Path, "*.tmp", SearchOption.AllDirectories));
    }

    [Fact]
    public async Task 取消后不发布临时轨并可重试损坏重建与音源替换()
    {
        using TemporaryDirectory temp = new();
        var grant = CreateGrant(temp, "test.wav", 1500);
        using var cache = new BackendAudioSpectrumCache(temp.Path, Executor());
        using CancellationTokenSource cancel = new();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cache.AcquireAsync(grant,
            new OnProgress(value => { if (value.Stage == "prepared") cancel.Cancel(); }), cancel.Token));
        Assert.Empty(Directory.GetFiles(temp.Path, "*.tmp", SearchOption.AllDirectories));
        Assert.Empty(Directory.GetFiles(temp.Path, "*.mks", SearchOption.AllDirectories));
        string path, digest;
        using (var retry = await cache.AcquireAsync(grant))
        {
            path = retry.Path;
            digest = retry.Digest;
        }
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        await File.WriteAllBytesAsync(path, [1, 2, 3, 4]);
        using var rebuilt = await cache.AcquireAsync(grant);
        Assert.Equal(digest, rebuilt.Digest);
        Assert.Equal(path, rebuilt.Path);
        var changed = CreateGrant(temp, "test.wav", 750, 50_000);
        await Assert.ThrowsAsync<InvalidDataException>(() => cache.AcquireAsync(grant));
        using var next = await cache.AcquireAsync(changed);
        Assert.NotEqual(rebuilt.Path, next.Path);
        Assert.NotEqual(rebuilt.Digest, next.Digest);
    }

    [Fact]
    public async Task 预算内仅回收未借用的旧轨且失败后没有候选文件()
    {
        using TemporaryDirectory temp = new();
        var one = CreateGrant(temp, "one.wav", 1500);
        var two = CreateGrant(temp, "two.wav", 750);
        using var cache = new BackendAudioSpectrumCache(temp.Path, Executor(), diskBytes: 220_000);
        string previous;
        using (var active = await cache.AcquireAsync(one))
        {
            previous = active.Path;
            var failure = await Assert.ThrowsAsync<RenderSessionFailureException>(() => cache.AcquireAsync(two));
            Assert.Equal("AudioSpectrumCacheFull", failure.Code);
            Assert.True(File.Exists(previous));
            Assert.Empty(Directory.GetFiles(temp.Path, "*.tmp", SearchOption.AllDirectories));
        }
        using var next = await cache.AcquireAsync(two);
        Assert.False(File.Exists(previous));
        Assert.True(File.Exists(next.Path));
    }

    private static WorkerBackendAnalysisExecutor Executor()
        => new(new WorkerProcessOptions("dotnet", [WorkerBinaryLocator.LocateBackendWorkerDll()]),
            TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe);

    private static BackendAudioAnalysisGrant CreateGrant(TemporaryDirectory temp, string name, int frequency, int count = 48_001)
    {
        string path = temp.FilePath(name);
        float[] samples = new float[count];
        for (int i = 0; i < count; i++) samples[i] = (float)(.5 * Math.Sin(Math.Tau * frequency * i / 48_000));
        WavWriter.Write(path, samples, 48_000);
        using var file = File.OpenRead(path);
        return new(path, file.Length, Convert.ToHexStringLower(SHA256.HashData(file)));
    }

    private sealed class OnProgress(Action<BackendAnalysisProgressDto> report) : IProgress<BackendAnalysisProgressDto>
    {
        public void Report(BackendAnalysisProgressDto value) => report(value);
    }
}
