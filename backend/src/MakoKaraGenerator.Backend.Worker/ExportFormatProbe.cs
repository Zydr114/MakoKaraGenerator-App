using CliWrap;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Export;
using MakoKaraGenerator.Media;

namespace MakoKaraGenerator.Backend.Worker;

/// <summary>将编译选项、驱动实测结果和 WebM Alpha 往返测试组合为每个导出预设的能力。</summary>
internal static class ExportFormatProbe
{
    internal static async Task<WorkerExportFormatCapability[]> ProbeAsync(string ffmpeg, string encoders,
        string decoders, string muxers, string demuxers, CancellationToken token)
    {
        var mux = ToolNames(muxers, "E");
        var demux = ToolNames(demuxers, "D");
        var audio = ToolNames(encoders, "A");
        var video = ToolNames(decoders, "V");
        var results = await Task.WhenAll(ExportProfile.All.Select(ProbeOneAsync)).ConfigureAwait(false);
        return [.. results.OfType<WorkerExportFormatCapability>()];

        async Task<WorkerExportFormatCapability?> ProbeOneAsync(ExportProfile profile)
        {
            if (!mux.Contains(profile.Muxer) || !demux.Contains(profile.Demuxer)) return null;
            var format = ExportVideoFormatExtensions.FromId(profile.Id);
            var working = await HardwareEncoderProbe.ProbeWorkingAsync(ffmpeg, encoders, format, token).ConfigureAwait(false);
            if (working.Count == 0) return null;
            if (profile is { HasAlpha: true, VideoCodec: "vp9" }
                && (!video.Contains("libvpx-vp9") || !await RoundTripAlphaAsync(ffmpeg, token).ConfigureAwait(false)))
                return null;
            return new(profile.Id, [.. working.Select(encoder => encoder.ToString().ToLowerInvariant())],
                audio.Contains(profile.AudioEncoder));
        }
    }

    private static HashSet<string> ToolNames(string output, string flag) =>
        output.Split('\n').Select(line => line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries))
            .Where(columns => columns.Length >= 2 && (columns[0].StartsWith(flag, StringComparison.Ordinal)
                || (flag is "D" or "E" && columns[0] == "DE")))
            .SelectMany(columns => columns[1].Split(',')).ToHashSet(StringComparer.Ordinal);

    // The native VP9 decoder can silently omit alpha. Probe both the actual muxer and libvpx decoder.
    // Memory-only input and output avoid granting the capabilities Worker any new filesystem access.
    private static async Task<bool> RoundTripAlphaAsync(string ffmpeg, CancellationToken token)
    {
        const int width = 96, height = 32;
        byte[] frame = new byte[width * height * 4];
        for (int i = 0; i < width * height; i++)
            frame[i * 4 + 3] = (i % width) switch { < 32 => 0, < 64 => 127, _ => 255 };
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(5));
        try
        {
            using var webm = new MemoryStream();
            using var alpha = new MemoryStream();
            var encode = await Cli.Wrap(ffmpeg).WithValidation(CommandResultValidation.None)
                .WithArguments(["-v", "error", "-nostdin", "-f", "rawvideo", "-pix_fmt", "bgra", "-s", "96x32",
                    "-i", "pipe:0", "-frames:v", "1", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p",
                    "-crf", "20", "-b:v", "0", "-f", "webm", "pipe:1"])
                .WithStandardInputPipe(PipeSource.FromBytes(frame))
                .WithStandardOutputPipe(PipeTarget.ToStream(webm))
                .ExecuteAsync(timeout.Token).ConfigureAwait(false);
            if (encode.ExitCode != 0) return false;
            webm.Position = 0;
            var decode = await Cli.Wrap(ffmpeg).WithValidation(CommandResultValidation.None)
                .WithArguments(["-v", "error", "-nostdin", "-noauto_conversion_filters", "-f", "matroska",
                    "-c:v", "libvpx-vp9", "-i", "pipe:0", "-frames:v", "1", "-vf", "alphaextract",
                    "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"])
                .WithStandardInputPipe(PipeSource.FromStream(webm))
                .WithStandardOutputPipe(PipeTarget.ToStream(alpha))
                .ExecuteAsync(timeout.Token).ConfigureAwait(false);
            byte[] data = alpha.ToArray();
            return decode.ExitCode == 0 && data.Length == width * height
                && data[16] <= 4 && data[48] is >= 123 and <= 131 && data[80] >= 251;
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested) { return false; }
        catch (IOException) { return false; }
    }
}
