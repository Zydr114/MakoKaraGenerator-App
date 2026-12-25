using System.Diagnostics;
using System.Globalization;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Export;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;
using SkiaSharp;

namespace MakoKaraGenerator.Backend.Worker.Tests;

public sealed class GpuZeroCopyExportTests : IDisposable
{
    private readonly TemporaryDirectory _directory = new();

    public void Dispose() => _directory.Dispose();

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public async Task LinuxVulkan零拷贝导出无音轨与带音轨均验证通过且像素准确()
    {
        if (!OperatingSystem.IsLinux())
            return;

        Project project = CreateProject();
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var sessionFactory = new ProjectRenderSessionFactory(
            compiler,
            videos,
            renderBackend: "vulkan",
            graphPixelChecks: false);
        using var fallbackPipeline = new SkiaRenderPipeline(new SkiaTextLayoutEngine());
        var exporter = new VideoExporter(fallbackPipeline, new FfmpegMediaProbe(), new FfmpegMediaEncoder(), sessionFactory);

        // 1. 无音轨导出 + 预览采样回调
        string silentOut = Path.Combine(_directory.Path, "zerocopy_silent.mp4");
        int previewCount = 0;
        ExportReport silentReport = await exporter.ExportAsync(project, new VideoExportOptions
        {
            OutputPath = silentOut,
            IncludeAudio = false,
            VideoEncoder = ExportVideoEncoder.Vaapi,
            Quality = ExportQuality.Standard,
            RenderQuality = RenderQuality.Final,
            OnPreviewSample = _ => Interlocked.Increment(ref previewCount),
        });

        Assert.True(silentReport.IsVerified, $"无音轨零拷贝成片未通过校验：{string.Join("; ", silentReport.Warnings)}");
        Assert.Equal(60, silentReport.FramesWritten);
        Assert.Contains("Vulkan DMA-BUF zero-copy", silentReport.EncoderSettings, StringComparison.Ordinal);
        Assert.True(previewCount >= 1, "低频导出预览回调应至少触发一次。");

        string framePath = Path.Combine(_directory.Path, "frame30.png");
        await ExtractFrameAsync(silentOut, framePath, frameIndex: 30);
        using SKBitmap bitmap = SKBitmap.Decode(framePath)
            ?? throw new InvalidOperationException("无法解码零拷贝导出的视频帧。");
        Assert.Equal(640, bitmap.Width);
        Assert.Equal(360, bitmap.Height);
        // 角落应接近纯蓝背景 #1030A0 (R=16, G=48, B=160)，中间应有亮色歌词像素。
        SKColor corner = bitmap.GetPixel(4, 4);
        Assert.InRange(corner.Red, 0, 36);
        Assert.InRange(corner.Green, 28, 68);
        Assert.InRange(corner.Blue, 140, 180);
        int paintedLyricsPixels = 0;
        byte maxR = 0, maxG = 0, maxB = 0;
        for (int y = 0; y < bitmap.Height; y++)
            for (int x = 0; x < bitmap.Width; x++)
            {
                SKColor c = bitmap.GetPixel(x, y);
                if (c.Red > maxR) maxR = c.Red;
                if (c.Green > maxG) maxG = c.Green;
                if (c.Blue > maxB) maxB = c.Blue;
                if (Math.Abs(c.Red - corner.Red) > 30 || Math.Abs(c.Green - corner.Green) > 30 || Math.Abs(c.Blue - corner.Blue) > 30)
                    paintedLyricsPixels++;
            }
        Assert.True(paintedLyricsPixels > 100, $"预期零拷贝画面包含歌词像素，实际仅 {paintedLyricsPixels}（corner={corner}, maxRGB=({maxR},{maxG},{maxB})）。");

        // 与标准 Skia 渲染同帧逐像素比对（证明无上下翻转、无错位、无色彩通道错乱）。
        using RenderFrame referenceFrame = fallbackPipeline.Render(new RenderRequest
        {
            Project = ProjectSnapshot.FromProject(project),
            TimeUs = 1_000_000,
            Quality = RenderQuality.Final,
        });
        ReadOnlySpan<byte> refBgra = referenceFrame.Pixels;
        long totalAbsDiff = 0;
        for (int y = 0; y < bitmap.Height; y++)
        {
            int row = y * bitmap.Width * 4;
            for (int x = 0; x < bitmap.Width; x++)
            {
                SKColor c = bitmap.GetPixel(x, y);
                int idx = row + x * 4;
                totalAbsDiff += Math.Abs(c.Blue - refBgra[idx])
                    + Math.Abs(c.Green - refBgra[idx + 1])
                    + Math.Abs(c.Red - refBgra[idx + 2]);
            }
        }
        double mae = totalAbsDiff / (double)(bitmap.Width * bitmap.Height * 3);
        Assert.True(mae < 4.0, $"零拷贝成片与标准渲染同帧 MAE={mae:F2} 过高，可能存在几何翻转或色偏。");

        // 2. 带音轨导出（验证 -c:v copy 极速音轨封装）
        string audioPath = Path.Combine(_directory.Path, "tone.wav");
        await RunFfmpegAsync("-hide_banner", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-y", audioPath);
        Project projectWithAudio = project with { AudioPath = audioPath };
        string muxedOut = Path.Combine(_directory.Path, "zerocopy_audio.mp4");
        ExportReport audioReport = await exporter.ExportAsync(projectWithAudio, new VideoExportOptions
        {
            OutputPath = muxedOut,
            IncludeAudio = true,
            VideoEncoder = ExportVideoEncoder.Vaapi,
            Quality = ExportQuality.Standard,
            RenderQuality = RenderQuality.Final,
        });

        Assert.True(audioReport.IsVerified, $"带音轨零拷贝成片未通过校验：{string.Join("; ", audioReport.Warnings)}");
        Assert.Equal(60, audioReport.FramesWritten);
        Assert.Equal("h264", audioReport.VideoCodecName);
        Assert.Equal("aac", audioReport.AudioCodecName);
        Assert.Contains("Vulkan DMA-BUF zero-copy", audioReport.EncoderSettings, StringComparison.Ordinal);
    }

    private static Project CreateProject()
    {
        const long durationUs = 2_000_000;
        LyricsDocument lyrics = LyricsDocument.Create(
        [
            LyricLine.Create(
                "l1",
                "零拷贝导出验证",
                new TimeRange(0, durationUs),
                TimingStatus.Edited,
                [
                    LyricToken.Create("t1", "零拷贝", new TimeRange(0, 1_000_000), TimingStatus.Edited),
                    LyricToken.Create("t2", "导出验证", new TimeRange(1_000_000, durationUs), TimingStatus.Edited),
                ]),
        ]);
        return Project.Create(
            "zerocopy-test",
            Composition.Create(640, 360, FrameRate.Fps30, RgbaColor.Parse("#1030A0"), outputDurationUs: durationUs),
            lyrics);
    }

    private static async Task ExtractFrameAsync(string videoPath, string framePath, int frameIndex)
        => await RunFfmpegAsync(
            "-hide_banner", "-loglevel", "error",
            "-i", videoPath,
            "-vf", string.Create(CultureInfo.InvariantCulture, $"select=eq(n\\,{frameIndex})"),
            "-frames:v", "1",
            "-y", framePath);

    private static async Task RunFfmpegAsync(params string[] args)
    {
        ProcessStartInfo info = new("ffmpeg") { RedirectStandardError = true, RedirectStandardOutput = true };
        foreach (string arg in args) info.ArgumentList.Add(arg);
        using Process p = Process.Start(info) ?? throw new InvalidOperationException("无法启动 ffmpeg。");
        string stderr = await p.StandardError.ReadToEndAsync();
        await p.WaitForExitAsync();
        Assert.True(p.ExitCode == 0, $"ffmpeg 失败：{stderr}");
    }
}
