using static MakoKaraGenerator.Export.ExportVideoEncoder;

namespace MakoKaraGenerator.Export.Tests;

public sealed class HardwareEncoderProbeTests
{
    private static readonly ExportVideoEncoder[] Candidates = [Qsv, Nvenc];
    private const string Listing = """
        V..... h264_nvenc
        V..... h264_qsv
        V..... libx264
        """;

    [Theory]
    [InlineData(0x10de, Nvenc)]
    [InlineData(0x1002, Amf)]
    [InlineData(0x8086, Qsv)]
    [InlineData(0x1234, Nvenc)]
    [InlineData(null, Nvenc)]
    public void WindowsAutoPrefersVerifiedEncoderFromRendererVendor(int? vendor, ExportVideoEncoder expected)
    {
        ExportVideoEncoder[] working = [Nvenc, Amf, Qsv, Software];
        Assert.Equal(expected, HardwareEncoderProbe.SelectWorking(working, (uint?)vendor));
        Assert.Equal(Nvenc, working[0]); // 不改变其他设备共用的能力缓存。
    }

    [Fact]
    public async Task WindowsAutoKeepsProbeFallbackAndHonorsExplicitChoices()
    {
        Assert.Equal(Amf, HardwareEncoderProbe.SelectWorking([Amf, Software], 0x10de));
        Assert.Equal(Software, HardwareEncoderProbe.SelectWorking([Software], 0x10de));
        Assert.Equal(Software, HardwareEncoderProbe.SelectWorking([], 0x10de));
        Assert.Equal(Qsv, await HardwareEncoderProbe.ResolveBestAsync("unused", ExportVideoFormat.OpaqueMp4,
            Qsv, CancellationToken.None, 0x10de));
        Assert.Equal(Software, await HardwareEncoderProbe.ResolveBestAsync("unused", ExportVideoFormat.OpaqueMp4,
            Software, CancellationToken.None, 0x10de));
    }

    [Theory]
    [InlineData(Nvenc)]
    [InlineData(Amf)]
    [InlineData(Qsv)]
    [InlineData(Vaapi)]
    public void BuildProbeArguments_UsesOneRawBgraFrameFromStdin(ExportVideoEncoder encoder)
    {
        const string device = "/dev/dri/renderD129";
        var args = HardwareEncoderProbe.BuildProbeArguments(encoder, device).ToList();
        string[] input = ["-f", "rawvideo", "-pix_fmt", "bgra", "-s", "256x256", "-r", "25", "-i", "pipe:0", "-frames:v", "1"];
        int inputIndex = args.IndexOf("-f");

        Assert.Equal(input, args.Skip(inputIndex).Take(input.Length));
        Assert.DoesNotContain("lavfi", args);
        if (encoder == Vaapi)
        {
            int deviceIndex = args.IndexOf("-vaapi_device");
            Assert.InRange(deviceIndex, 0, inputIndex - 2);
            Assert.Equal(device, args[deviceIndex + 1]);
        }
    }

    [Fact]
    public async Task ProbeWorkingAsync_IsolatesHardwareAndSoftwareResultsByFormat()
    {
        using TemporaryDirectory directory = new();
        string executable = CreatePythonWrapper(directory, """
            import sys
            if '-encoders' in sys.argv:
                print(' V..... h264_nvenc')
                print(' V..... hevc_nvenc')
                print(' V..... libx265')
                print(' V..... libvpx-vp9')
                sys.exit(0)
            sys.stdin.buffer.read()
            sys.exit(0 if 'h264_nvenc' in sys.argv else 1)
            """);

        async Task<IReadOnlyList<ExportVideoEncoder>> Probe(ExportVideoFormat format) =>
            await HardwareEncoderProbe.ProbeWorkingAsync(executable, null, format, CancellationToken.None);

        try
        {
            Assert.Equal<ExportVideoEncoder>([Nvenc], await Probe(ExportVideoFormat.OpaqueMp4));
            Assert.Equal<ExportVideoEncoder>([Software], await Probe(ExportVideoFormat.OpaqueMp4Hevc));
            Assert.Equal<ExportVideoEncoder>([Software], await Probe(ExportVideoFormat.TransparentWebmVp9));
            Assert.Empty(await Probe(ExportVideoFormat.TransparentMovAnimation));
            Assert.Equal<ExportVideoEncoder>([Nvenc], await Probe(ExportVideoFormat.OpaqueMp4));
        }
        finally
        {
            HardwareEncoderProbe.InvalidateCache(executable);
        }
    }

    [Fact]
    public async Task ProbeWorkingAsync_ProbesInParallelAndReturnsCandidateOrder()
    {
        using TemporaryDirectory directory = new();
        string executable = CreatePythonWrapper(directory, """
            import sys, time
            from pathlib import Path

            assert len(sys.stdin.buffer.read()) == 256 * 256 * 4
            codec = sys.argv[sys.argv.index('-c:v') + 1]
            other = 'h264_nvenc' if codec == 'h264_qsv' else 'h264_qsv'
            directory = Path(__file__).parent
            (directory / codec).touch()
            while not (directory / other).exists():
                time.sleep(0.01)
            if codec == 'h264_qsv':
                time.sleep(0.2)
            """);

        var working = await HardwareEncoderProbe.ProbeWorkingAsync(executable, Listing, Candidates,
            TimeSpan.FromSeconds(10), CancellationToken.None);

        Assert.Equal<ExportVideoEncoder>([Qsv, Nvenc, Software], working);
    }

    [Fact]
    public async Task ProbeWorkingAsync_HandlesEncoderExitingBeforeReadingStdin()
    {
        using TemporaryDirectory directory = new();
        string executable = CreatePythonWrapper(directory, """
            import sys
            if 'h264_qsv' in sys.argv:
                sys.exit(17)
            sys.stdin.buffer.read()
            """);

        var working = await HardwareEncoderProbe.ProbeWorkingAsync(executable, Listing, Candidates,
            TimeSpan.FromSeconds(10), CancellationToken.None);

        Assert.Equal<ExportVideoEncoder>([Nvenc, Software], working);
    }

    [Fact]
    public async Task InvalidateCache_ClearsMemoryAndDiskCacheSoProbeReRuns()
    {
        using TemporaryDirectory directory = new();
        string counterFile = directory.FilePath("count.txt");
        string executable = CreatePythonWrapper(directory, $$"""
            import sys
            from pathlib import Path
            if '-encoders' in sys.argv:
                p = Path({{System.Text.Json.JsonSerializer.Serialize(counterFile)}})
                count = int(p.read_text()) + 1 if p.exists() else 1
                p.write_text(str(count))
                print(' V..... libx264')
                sys.exit(0)
            sys.exit(1)
            """);

        HardwareEncoderProbe.InvalidateCache(executable);
        var first = await HardwareEncoderProbe.ProbeWorkingAsync(executable, CancellationToken.None);
        Assert.Equal<ExportVideoEncoder>([Software], first);
        Assert.Equal("1", File.ReadAllText(counterFile));

        // 命中缓存，不重跑 ffmpeg。
        var second = await HardwareEncoderProbe.ProbeWorkingAsync(executable, CancellationToken.None);
        Assert.Equal<ExportVideoEncoder>([Software], second);
        Assert.Equal("1", File.ReadAllText(counterFile));

        // 主动失效后，内存与磁盘缓存均被清除，必须重新探测。
        HardwareEncoderProbe.InvalidateCache(executable);
        var third = await HardwareEncoderProbe.ProbeWorkingAsync(executable, CancellationToken.None);
        Assert.Equal<ExportVideoEncoder>([Software], third);
        Assert.Equal("2", File.ReadAllText(counterFile));
    }

    [Fact]
    public async Task ProbeWorkingAsync_InMemoryCacheExpiresAfterTtl()
    {
        using TemporaryDirectory directory = new();
        string counterFile = directory.FilePath("ttl-count.txt");
        string executable = CreatePythonWrapper(directory, $$"""
            import sys
            from pathlib import Path
            if '-encoders' in sys.argv:
                p = Path({{System.Text.Json.JsonSerializer.Serialize(counterFile)}})
                count = int(p.read_text()) + 1 if p.exists() else 1
                p.write_text(str(count))
                print(' V..... libx264')
                sys.exit(0)
            sys.exit(1)
            """);

        long now = 1_700_000_000;
        var originalClock = HardwareEncoderProbe.UtcUnixSecondsProvider;
        HardwareEncoderProbe.UtcUnixSecondsProvider = () => now;
        try
        {
            HardwareEncoderProbe.InvalidateCache(executable);
            var first = await HardwareEncoderProbe.ProbeWorkingAsync(executable, CancellationToken.None);
            Assert.Equal<ExportVideoEncoder>([Software], first);
            Assert.Equal("1", File.ReadAllText(counterFile));

            // 200 秒内命中进程内缓存，不重跑探测。
            now += 200;
            var cached = await HardwareEncoderProbe.ProbeWorkingAsync(executable, CancellationToken.None);
            Assert.Equal<ExportVideoEncoder>([Software], cached);
            Assert.Equal("1", File.ReadAllText(counterFile));

            // 超过纯软编 300 秒 TTL 后，进程内内存缓存也必须过期并重新探测。
            now += 101;
            var refreshed = await HardwareEncoderProbe.ProbeWorkingAsync(executable, CancellationToken.None);
            Assert.Equal<ExportVideoEncoder>([Software], refreshed);
            Assert.Equal("2", File.ReadAllText(counterFile));
        }
        finally
        {
            HardwareEncoderProbe.UtcUnixSecondsProvider = originalClock;
            HardwareEncoderProbe.InvalidateCache(executable);
        }
    }

    [Fact]
    public async Task FfmpegMediaEncoder_HardwareFailureAfterStart_InvalidatesProbeCache()
    {
        using TemporaryDirectory directory = new();
        string probeCountFile = directory.FilePath("probe-count.txt");
        string executable = CreatePythonWrapper(directory, $$"""
            import sys
            from pathlib import Path
            if '-encoders' in sys.argv:
                p = Path({{System.Text.Json.JsonSerializer.Serialize(probeCountFile)}})
                count = int(p.read_text()) + 1 if p.exists() else 1
                p.write_text(str(count))
                print(' V..... h264_nvenc')
                print(' V..... libx264')
                sys.exit(0)
            if '-frames:v' in sys.argv:
                sys.stdin.buffer.read()
                sys.exit(0)
            # 模拟真实导出在管道启动后读入首帧时硬件编码上下文初始化失败退出。
            sys.stdin.buffer.read(16)
            sys.stderr.write('simulated hardware encoder init failure on first frame\n')
            sys.exit(1)
            """);

        HardwareEncoderProbe.InvalidateCache(executable);
        try
        {
            var initial = await HardwareEncoderProbe.ProbeWorkingAsync(executable, CancellationToken.None);
            Assert.Equal<ExportVideoEncoder>([Nvenc, Software], initial);
            Assert.Equal("1", File.ReadAllText(probeCountFile));

            var encoder = new FfmpegMediaEncoder(executable);
            var request = new VideoEncodingRequest
            {
                OutputPath = directory.FilePath("out.mp4"),
                Width = 256,
                Height = 144,
                FrameRate = MakoKaraGenerator.Core.Time.FrameRate.Fps30,
                TotalFrames = 1,
                Quality = ExportQualityPreset.For(ExportQuality.Draft),
                Format = ExportVideoFormat.OpaqueMp4,
                VideoEncoder = Auto,
                Overwrite = true,
            };

            await using var session = await encoder.StartAsync(request, CancellationToken.None);
            var target = MakoKaraGenerator.Rendering.RenderTarget.FromComposition(
                MakoKaraGenerator.Core.Projects.Composition.Create(256, 144, MakoKaraGenerator.Core.Time.FrameRate.Fps30, outputDurationUs: 1_000_000));
            var frame = new MakoKaraGenerator.Rendering.RenderFrame(
                new byte[256 * 144 * 4], target, MakoKaraGenerator.Rendering.PixelFormat.Bgra8888Premultiplied, 0);
            try
            {
                await session.WriteFrameAsync(frame, CancellationToken.None);
                await Assert.ThrowsAsync<IOException>(() => session.CompleteAsync(CancellationToken.None));
            }
            catch (IOException)
            {
                // 进程若在 WriteFrameAsync 期间已关闭管道，同样属于运行时硬件失败并应清缓存。
            }

            // 缓存已被清除，再次探测会重新调用 ffmpeg -encoders。
            var reProbed = await HardwareEncoderProbe.ProbeWorkingAsync(executable, CancellationToken.None);
            Assert.Equal<ExportVideoEncoder>([Nvenc, Software], reProbed);
            Assert.Equal("2", File.ReadAllText(probeCountFile));
        }
        finally
        {
            HardwareEncoderProbe.InvalidateCache(executable);
        }
    }

    private static string CreatePythonWrapper(TemporaryDirectory directory, string pythonSource)
    {
        if (OperatingSystem.IsWindows())
        {
            string pyPath = directory.FilePath("ffmpeg.py");
            File.WriteAllText(pyPath, pythonSource);
            string cmdPath = directory.FilePath("ffmpeg.cmd");
            File.WriteAllText(cmdPath, $"@echo off\r\n\"{TestMediaToolPaths.Python}\" \"{pyPath}\" %*\r\n");
            return cmdPath;
        }

        string scriptPath = directory.FilePath("ffmpeg");
        File.WriteAllText(scriptPath, "#!/usr/bin/env python3\n" + pythonSource.Replace("\r\n", "\n", StringComparison.Ordinal));
        File.SetUnixFileMode(scriptPath, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return scriptPath;
    }
}
