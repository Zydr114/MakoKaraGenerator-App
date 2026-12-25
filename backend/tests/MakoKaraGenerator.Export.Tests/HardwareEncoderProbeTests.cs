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
