using System.Globalization;
using System.Text.Json;
using CliWrap;
using MakoKaraGenerator.Processes;

namespace MakoKaraGenerator.Media;

public sealed partial class FfmpegMediaProbe
{
    /// <summary>
    /// Verify a managed export with the selected container's demuxer. WebM Alpha needs an explicit
    /// libvpx decode because the default VP9 decoder can return only the color planes.
    /// </summary>
    public async Task<MediaFileInfo?> ProbeExportAsync(string filePath, string ffmpegPath, ExportProfile profile,
        bool fullDecode, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(filePath);
        ArgumentException.ThrowIfNullOrWhiteSpace(ffmpegPath);
        ArgumentNullException.ThrowIfNull(profile);
        bool webm = profile.Muxer == "webm";
        bool verifyAlpha = webm && profile.HasAlpha;
        List<string> args = ["-v", "error", "-show_entries",
            "stream=index,codec_type,codec_name,width,height,r_frame_rate,duration,pix_fmt,nb_frames,nb_read_packets,nb_read_frames,sample_rate"
            + ":stream_disposition=default:stream_tags=alpha_mode,duration:format=duration,format_name",
            "-of", "json", "-count_packets"];
        // For VP9 Alpha the actual decoded count comes from the alpha verification pass below.
        if (fullDecode && !verifyAlpha) args.Add("-count_frames");
        AddInputPolicy(args, profile.Demuxer);
        args.Add(filePath);
        var info = ParseFile(await ExecuteProbeAsync(args, cancellationToken, rejectErrorOutput: true).ConfigureAwait(false));
        if (!webm || info?.Video is not { } video) return info;

        if (video.CodecName != profile.VideoCodec || video.AlphaDeclared != profile.HasAlpha)
            throw new IOException("WebM 视频编码或 Alpha 声明不符合导出预设。");

        var streams = info.Streams.ToBuilder();
        if (verifyAlpha)
        {
            long count = await VerifyAlphaAsync(filePath, ffmpegPath, profile, fullDecode, cancellationToken).ConfigureAwait(false);
            // libvpx may end the filtered output early without a non-zero exit code when later
            // packets have no alpha payload. Every packet in our fixed-rate export needs a frame.
            if (fullDecode && count != video.PacketCount)
                throw new IOException("WebM 的 Alpha 解码帧数与视频封包数不匹配。");
            streams[streams.IndexOf(video)] = video with
            {
                PixelFormat = profile.PixelFormat,
                DecodedFrameCount = fullDecode ? count : null,
            };
        }

        if (info.HasAudio)
        {
            if (streams.Any(s => s.IsAudio && (s.CodecName != profile.AudioCodec || s.SampleRate != 48_000)))
                throw new IOException("WebM 导出需要 48 kHz Opus 音轨。");
            // Many Matroska files only carry DURATION tags. A strict decode counts the effective
            // samples after Opus pre-skip and discard padding. Never assign all tracks the file duration.
            if (fullDecode || streams.Any(s => s.IsAudio && s.DurationUs <= 0))
            {
                var samples = await CountAudioSamplesAsync(filePath, profile, info, cancellationToken).ConfigureAwait(false);
                for (int i = 0; i < streams.Count; i++)
                {
                    if (streams[i] is not { IsAudio: true } track) continue;
                    long frames = samples[track.Index];
                    if (frames <= 0) throw new IOException("未能读取 WebM 音轨的有效采样。");
                    streams[i] = track with { DurationUs = checked((long)((Int128)frames * 1_000_000 / track.SampleRate)) };
                }
            }
        }
        return info with { Streams = streams.ToImmutable() };
    }

    private static async Task<long> VerifyAlphaAsync(string path, string ffmpegPath, ExportProfile profile,
        bool fullDecode, CancellationToken token)
    {
        // Disable implicit conversion so FFmpeg cannot fabricate an opaque plane. Fully transparent
        // and fully opaque frames are both legitimate content. Require actual native alpha planes.
        List<string> args = ["-v", "error", "-nostdin", "-xerror", "-noauto_conversion_filters"];
        AddInputPolicy(args, profile.Demuxer);
        args.AddRange(["-c:v", "libvpx-vp9", "-i", path, "-map", "0:v:0",
            "-vf", $"format={profile.PixelFormat},alphaextract", "-fps_mode", "passthrough"]);
        if (!fullDecode) args.AddRange(["-frames:v", "1"]);
        args.AddRange(["-nostats", "-stats_period", "3600", "-progress", "pipe:1", "-f", "null", "-"]);
        string output = await AudioExportTools.RunAsync(ffmpegPath, args, token).ConfigureAwait(false);
        long frames = 0;
        using var lines = new StringReader(output);
        while (lines.ReadLine() is { } line)
        {
            if (line.StartsWith("frame=", StringComparison.Ordinal))
                _ = long.TryParse(line.AsSpan(6), NumberStyles.Integer, CultureInfo.InvariantCulture, out frames);
            if (line == "progress=end" && frames > 0 && (fullDecode || frames == 1)) return frames;
        }
        throw new IOException("未能解码 WebM 的 Alpha 通道。");
    }

    private async Task<Dictionary<int, long>> CountAudioSamplesAsync(string path, ExportProfile profile,
        MediaFileInfo info, CancellationToken token)
    {
        // Read all audio tracks in one pass and retain only a bounded counter per track.
        var samples = info.Streams.Where(s => s.IsAudio).ToDictionary(s => s.Index, _ => 0L);
        List<string> args = ["-v", "error", "-select_streams", "a", "-show_entries", "frame=stream_index,nb_samples",
            "-of", "csv=p=0"];
        AddInputPolicy(args, profile.Demuxer);
        args.Add(path);
        await ExecuteProbeAsync(args, token, PipeTarget.Create(async (stream, cancellation) =>
        {
            using var reader = new StreamReader(stream);
            await foreach (string line in BoundedTextReader.ReadLinesAsync(reader, 64, true, cancellation).ConfigureAwait(false))
            {
                int comma = line.IndexOf(',');
                if (comma < 1 || !int.TryParse(line.AsSpan(0, comma), NumberStyles.None, CultureInfo.InvariantCulture, out int index)
                    || !samples.TryGetValue(index, out long count)
                    || !int.TryParse(line.AsSpan(comma + 1), NumberStyles.None, CultureInfo.InvariantCulture, out int length)
                    || length <= 0)
                    throw new IOException("WebM 音频解码采样数无效。");
                samples[index] = checked(count + length);
            }
        }), rejectErrorOutput: true).ConfigureAwait(false);
        return samples;
    }

    private static string? ReadStreamTag(JsonElement stream, string name)
    {
        if (stream.TryGetProperty("tags", out var tags) && tags.ValueKind == JsonValueKind.Object)
            foreach (var tag in tags.EnumerateObject())
                if (tag.Name.Equals(name, StringComparison.OrdinalIgnoreCase) && tag.Value.ValueKind == JsonValueKind.String)
                    return tag.Value.GetString();
        return null;
    }

    private static long? ReadTaggedDurationUs(JsonElement stream)
    {
        // FFmpeg writes HH:MM:SS.nnnnnnnnn, including hour values above 23.
        if (ReadStreamTag(stream, "duration") is not { } tag) return null;
        var parts = tag.Split(':');
        if (parts.Length != 3
            || !int.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out int hours)
            || !int.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out int minutes) || minutes >= 60
            || !decimal.TryParse(parts[2], NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out decimal seconds)
            || seconds >= 60) return null;
        return (long)((hours * 3600m + minutes * 60 + seconds) * 1_000_000);
    }
}
