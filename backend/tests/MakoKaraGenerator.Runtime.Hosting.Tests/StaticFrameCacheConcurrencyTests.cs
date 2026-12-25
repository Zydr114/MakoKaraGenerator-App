using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

public sealed class StaticFrameCacheConcurrencyTests
{
    [Fact]
    public async Task MultiLaneConcurrentStaticFramesNeverMixOrCorruptPixels()
    {
        // 两段相隔较远的静态歌词区间（避开 500ms 羽化保护窗），在 8 路并发下高速交替触发静态帧缓存写入与命中复制。
        const long durationUs = 12_000_000;
        var line1 = LyricLine.Create(
            "l1",
            "ALPHA STATIC LINE",
            new TimeRange(0, 5_000_000),
            TimingStatus.Edited,
            [LyricToken.Create("t1", "ALPHA STATIC LINE", new TimeRange(0, 5_000_000), TimingStatus.Edited)]);
        var line2 = LyricLine.Create(
            "l2",
            "OMEGA STATIC LINE",
            new TimeRange(6_000_000, 11_000_000),
            TimingStatus.Edited,
            [LyricToken.Create("t2", "OMEGA STATIC LINE", new TimeRange(6_000_000, 11_000_000), TimingStatus.Edited)]);
        var project = Project.Create(
            "static-cache-race-test",
            Composition.Create(320, 180, FrameRate.Fps30, RgbaColor.Parse("#102030"), outputDurationUs: durationUs),
            LyricsDocument.Create([line1, line2]));
        var snapshot = ProjectSnapshot.FromProject(project);

        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "cpu", graphPixelChecks: false);

        // 先用单路渲染获取两个不同静态场景（无词元边界羽化）的权威参考像素。
        long[] distinctTimes = [2_000_000, 8_000_000, 5_500_000];
        Dictionary<long, byte[]> references = [];
        await using (var refSession = await factory.CreateParallelAsync(snapshot, 1))
        {
            foreach (long t in distinctTimes)
            {
                using var frame = await refSession.RenderAsync(RenderRequest.At(snapshot, t));
                references[t] = frame.PixelMemory.ToArray();
            }
        }
        // 确保三种静态场景的参考帧确实互不相同，否则无法检出混帧。
        Assert.False(references[distinctTimes[0]].AsSpan().SequenceEqual(references[distinctTimes[1]]));
        Assert.False(references[distinctTimes[0]].AsSpan().SequenceEqual(references[distinctTimes[2]]));

        // 8 路并发高频交替请求这三种静态帧，压测 TryCloneCachedStaticFrame 与 StoreStaticFrameCache 并发读写。
        await using var parallelSession = (IConcurrentRenderFrameSession)await factory.CreateParallelAsync(snapshot, 8);
        Assert.True(parallelSession.MaxConcurrency >= 8);

        var jobs = new List<(long TimeUs, Task<RenderFrame> Task)>(160);
        for (int i = 0; i < 160; i++)
        {
            long timeUs = distinctTimes[(i / 2) % distinctTimes.Length];
            var task = await parallelSession.BeginRenderAsync(RenderRequest.At(snapshot, timeUs));
            jobs.Add((timeUs, task));
        }

        foreach (var (timeUs, task) in jobs)
        {
            using var frame = await task;
            Assert.True(
                frame.PixelMemory.Span.SequenceEqual(references[timeUs]),
                $"并发静态帧缓存命中出现像素不一致或混帧（timeUs={timeUs}）。");
        }
    }
}
