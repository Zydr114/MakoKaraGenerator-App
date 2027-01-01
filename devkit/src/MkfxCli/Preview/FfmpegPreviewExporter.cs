using System.Diagnostics;
using System.Globalization;
using System.Text;
using MakoKaraGenerator.MkfxCli.Cli;

namespace MakoKaraGenerator.MkfxCli.Preview;

internal sealed record FfmpegProbeResult(
    bool Available,
    string Executable,
    string? VersionLine,
    bool HasLibVpxVp9,
    bool HasLibX264,
    string? Error);

internal static class FfmpegPreviewExporter
{
    internal static async Task<FfmpegProbeResult> ProbeAsync(string? executablePath = null, CancellationToken cancellationToken = default)
    {
        string exe = string.IsNullOrWhiteSpace(executablePath) ? "ffmpeg" : executablePath;
        try
        {
            using var proc = new Process
            {
                StartInfo = new ProcessStartInfo(exe)
                {
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                },
            };
            proc.StartInfo.ArgumentList.Add("-version");
            proc.Start();
            string stdout = await proc.StandardOutput.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
            string stderr = await proc.StandardError.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
            await proc.WaitForExitAsync(cancellationToken).ConfigureAwait(false);
            if (proc.ExitCode != 0)
                return new(false, exe, null, false, false, string.IsNullOrWhiteSpace(stderr) ? $"退出码 {proc.ExitCode}" : stderr.Trim());

            string? firstLine = stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault()?.Trim();
            string encodersOut = await RunSimpleOutputAsync(exe, ["-hide_banner", "-encoders"], cancellationToken).ConfigureAwait(false);
            bool vp9 = encodersOut.Contains("libvpx-vp9", StringComparison.Ordinal);
            bool x264 = encodersOut.Contains("libx264", StringComparison.Ordinal);
            return new(true, exe, firstLine, vp9, x264, null);
        }
        catch (Exception ex)
        {
            return new(false, exe, null, false, false, ex.Message);
        }
    }

    internal static async Task EncodeVideoAsync(
        string? ffmpegPath,
        string outputPath,
        string format,
        int width,
        int height,
        int fps,
        bool transparent,
        Func<Stream, CancellationToken, Task> writeFramesAsync,
        CancellationToken cancellationToken = default)
    {
        string exe = string.IsNullOrWhiteSpace(ffmpegPath) ? "ffmpeg" : ffmpegPath;
        string fmt = format.ToLowerInvariant();
        if (fmt == "mp4" && transparent)
            throw new CliUsageException("MP4 (H.264 yuv420p) 不支持透明通道；导出透明预览视频请使用 --format webm。");
        if (fmt == "mp4" && ((width & 1) != 0 || (height & 1) != 0))
            throw new CliUsageException($"MP4 预览要求宽高为偶数，当前为 {width}x{height}。");

        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outputPath))!);
        string tempOut = outputPath + "." + Guid.NewGuid().ToString("N") + ".tmp" + Path.GetExtension(outputPath);

        List<string> args =
        [
            "-hide_banner",
            "-loglevel", "error",
            "-y",
            "-f", "rawvideo",
            "-pix_fmt", "bgra",
            "-s", string.Create(CultureInfo.InvariantCulture, $"{width}x{height}"),
            "-r", fps.ToString(CultureInfo.InvariantCulture),
            "-i", "pipe:0",
            "-an",
        ];

        if (fmt == "webm")
        {
            args.AddRange([
                "-c:v", "libvpx-vp9",
                "-pix_fmt", transparent ? "yuva420p" : "yuv420p",
                "-crf", "32",
                "-b:v", "0",
                "-deadline", "good",
                "-cpu-used", "4",
                "-row-mt", "1",
            ]);
            if (transparent)
                args.AddRange(["-auto-alt-ref", "0"]);
        }
        else if (fmt == "mp4")
        {
            args.AddRange([
                "-c:v", "libx264",
                "-pix_fmt", "yuv420p",
                "-crf", "22",
                "-preset", "medium",
                "-movflags", "+faststart",
            ]);
        }
        else
        {
            throw new CliUsageException($"不支持的视频格式：{format}（支持 webm / mp4 / webp / png-seq）。");
        }

        args.Add(tempOut);

        try
        {
            using var proc = new Process
            {
                StartInfo = new ProcessStartInfo(exe)
                {
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                },
            };
            foreach (string arg in args)
                proc.StartInfo.ArgumentList.Add(arg);

            try
            {
                proc.Start();
            }
            catch (Exception ex)
            {
                throw new CliEnvironmentException($"无法启动 ffmpeg（{exe}）：{ex.Message}。请安装 ffmpeg 或通过 --ffmpeg 指定路径，也可使用 --format webp / png-seq 无依赖导出。", ex);
            }

            Task<string> stderrTask = proc.StandardError.ReadToEndAsync(cancellationToken);
            Task<string> stdoutTask = proc.StandardOutput.ReadToEndAsync(cancellationToken);

            try
            {
                await writeFramesAsync(proc.StandardInput.BaseStream, cancellationToken).ConfigureAwait(false);
                await proc.StandardInput.BaseStream.FlushAsync(cancellationToken).ConfigureAwait(false);
                proc.StandardInput.Close();
            }
            catch
            {
                try { if (!proc.HasExited) proc.Kill(entireProcessTree: true); }
                catch { /* ignore */ }
                throw;
            }

            await proc.WaitForExitAsync(cancellationToken).ConfigureAwait(false);
            string stderr = await stderrTask.ConfigureAwait(false);
            _ = await stdoutTask.ConfigureAwait(false);

            if (proc.ExitCode != 0)
            {
                throw new CliEnvironmentException($"ffmpeg 编码失败（退出码 {proc.ExitCode}）：{stderr.Trim()}");
            }

            File.Move(tempOut, outputPath, overwrite: true);
        }
        finally
        {
            if (File.Exists(tempOut))
            {
                try { File.Delete(tempOut); }
                catch { /* ignore */ }
            }
        }
    }

    private static async Task<string> RunSimpleOutputAsync(string exe, string[] args, CancellationToken ct)
    {
        using var proc = new Process
        {
            StartInfo = new ProcessStartInfo(exe)
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            },
        };
        foreach (string a in args) proc.StartInfo.ArgumentList.Add(a);
        proc.Start();
        string output = await proc.StandardOutput.ReadToEndAsync(ct).ConfigureAwait(false);
        await proc.WaitForExitAsync(ct).ConfigureAwait(false);
        return output;
    }
}
