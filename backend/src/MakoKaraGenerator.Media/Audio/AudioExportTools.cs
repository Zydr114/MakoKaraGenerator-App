using System.Globalization;
using System.Runtime.InteropServices;

namespace MakoKaraGenerator.Media;

/// <summary>Audio-export FFmpeg operations sharing the existing owned-process lifecycle.</summary>
public sealed class AudioExportTools(string ffmpegPath, string ffprobePath)
{
    /// <summary>Probe the offline engine first, then the configured FFmpeg filter.</summary>
    public async Task<bool> HasRubberBandAsync(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        using var processor = RubberBandOffline.TryCreate(ffmpegPath, 1, false);
        return processor is not null || await HasFfmpegRubberBandAsync(token).ConfigureAwait(false);
    }

    internal async Task<bool> HasFfmpegRubberBandAsync(CancellationToken token)
    {
        string filters = await RunAsync(ffmpegPath, ["-hide_banner", "-filters"], token).ConfigureAwait(false);
        return filters.Split('\n').Any(line => line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).ElementAtOrDefault(1) == "rubberband");
    }

    /// <summary>Execute an argument list and retain bounded diagnostics.</summary>
    public static async Task<string> RunAsync(string executable, IEnumerable<string> arguments, CancellationToken token,
        string? workingDirectory = null)
    {
        using var process = OwnedMediaProcess.Start(executable, arguments, workingDirectory);
        using var cancellation = token.Register(process.Terminate);
        try { return await process.ReadMetadataAsync(token).ConfigureAwait(false); }
        finally { await process.CloseAsync().ConfigureAwait(false); }
    }

    /// <summary>Decode the same first audio stream used by the existing exporter.</summary>
    public async Task DecodeAsync(string source, string format, string target, CancellationToken token)
    {
        AudioStreamInfo? info = await new FfmpegMediaProbe(ffprobePath).ProbeAsync(source, format, token).ConfigureAwait(false);
        if (info is null || info.Channels is not (1 or 2) || info.SampleRate is < 1 or > 192000)
            throw new IOException("音频采样率或声道不符合导出能力。");
        List<string> args = ["-v", "error", "-nostdin", "-xerror", "-err_detect", "explode"];
        SelfContainedAudioInput.AddPolicy(args);
        if (format == "mov") SelfContainedAudioInput.AddMovPolicy(args);
        args.AddRange(["-f", format, "-i", source, "-map", "0:a:0", "-ac", "2", "-ar", "44100",
            "-c:a", "pcm_f32le", "-f", "f32le", "-n", target]);
        await RunAsync(ffmpegPath, args, token).ConfigureAwait(false);
    }

    /// <summary>Process an entire stem continuously, retaining its original sample count.</summary>
    public async Task PitchAsync(string source, string target, int semitones, bool vocal, CancellationToken token)
    {
        if (semitones == 0) { File.Copy(source, target); return; }
        token.ThrowIfCancellationRequested();
        using var processor = RubberBandOffline.TryCreate(ffmpegPath, semitones, vocal);
        if (processor is not null)
        {
            await Task.Run(() => processor.Shift(source, target, token), token).ConfigureAwait(false);
            return;
        }
        await PitchWithFfmpegAsync(source, target, semitones, vocal, token).ConfigureAwait(false);
    }

    internal async Task PitchWithFfmpegAsync(string source, string target, int semitones, bool vocal, CancellationToken token)
    {
        long frames = new FileInfo(source).Length / 8;
        string ratio = Math.Pow(2, semitones / 12d).ToString("G17", CultureInfo.InvariantCulture);
        string filter = $"rubberband=pitch={ratio}:pitchq=quality:channels=together:transients=mixed:formant={(vocal ? "preserved" : "shifted")},apad,atrim=end_sample={frames}";
        await RunAsync(ffmpegPath, ["-v", "error", "-nostdin", "-f", "f32le", "-ar", "44100", "-ac", "2", "-i", source,
            "-af", filter, "-c:a", "pcm_f32le", "-f", "f32le", "-n", target], token).ConfigureAwait(false);
    }

    /// <summary>Mix stems in float PCM, then apply a single whole-track gain for 1 dB of peak headroom.</summary>
    public static double Mix(IReadOnlyList<(string Path, double Gain)> stems, string target, CancellationToken token)
    {
        using FileStream output = new(target, FileMode.CreateNew, FileAccess.ReadWrite);
        List<FileStream> sources = [];
        try
        {
            foreach (var stem in stems) sources.Add(File.OpenRead(stem.Path));
            if (sources.Count == 0 || sources.Any(file => file.Length != sources[0].Length || file.Length % 8 != 0))
                throw new IOException("混音分轨采样数不一致。");
            float[] sum = new float[16384];
            float[] buffer = new float[sum.Length];
            double peak = 0;
            while (sources[0].Position < sources[0].Length)
            {
                token.ThrowIfCancellationRequested();
                Array.Clear(sum);
                int count = (int)Math.Min(sum.Length, (sources[0].Length - sources[0].Position) / 4);
                for (int stem = 0; stem < sources.Count; stem++)
                {
                    sources[stem].ReadExactly(MemoryMarshal.AsBytes(buffer.AsSpan(0, count)));
                    for (int i = 0; i < count; i++) sum[i] += (float)(buffer[i] * stems[stem].Gain);
                }
                foreach (float value in sum.AsSpan(0, count))
                {
                    if (!float.IsFinite(value)) throw new IOException("混音产生了非有限采样。");
                    peak = Math.Max(peak, Math.Abs(value));
                }
                output.Write(MemoryMarshal.AsBytes(sum.AsSpan(0, count)));
            }
            double gain = peak > Math.Pow(10, -1d / 20) ? Math.Pow(10, -1d / 20) / peak : 1;
            if (gain < 1)
            {
                output.Position = 0;
                while (output.Position < output.Length)
                {
                    token.ThrowIfCancellationRequested();
                    long start = output.Position;
                    int count = (int)Math.Min(sum.Length, (output.Length - start) / 4);
                    output.ReadExactly(MemoryMarshal.AsBytes(sum.AsSpan(0, count)));
                    for (int i = 0; i < count; i++) sum[i] *= (float)gain;
                    output.Position = start;
                    output.Write(MemoryMarshal.AsBytes(sum.AsSpan(0, count)));
                }
            }
            return gain;
        }
        finally { foreach (var source in sources) source.Dispose(); }
    }

    /// <summary>Shared FFmpeg encoder settings for single-track exports and reusable audio tracks.</summary>
    public static string[] AudioEncodingArguments(ExportProfile profile, int? audioBitrateKbps = null)
    {
        ArgumentNullException.ThrowIfNull(profile);
        if (audioBitrateKbps is < 32 or > 320)
            throw new ArgumentOutOfRangeException(nameof(audioBitrateKbps));
        string rate = FormattableString.Invariant($"{audioBitrateKbps ?? 192}k");
        return profile.AudioCodec switch
        {
            "pcm_s16le" => ["-c:a", profile.AudioEncoder],
            "aac" => ["-c:a", profile.AudioEncoder, "-b:a", rate],
            "opus" => ["-c:a", profile.AudioEncoder, "-ar", "48000", "-b:a", rate],
            _ => throw new NotSupportedException("导出预设的音频编码不受支持。"),
        };
    }

    /// <summary>Encode one reusable track and return the intermediate path chosen for its codec.</summary>
    public async Task<string> EncodeAsync(string source, string targetStem, ExportProfile profile, decimal durationSeconds,
        CancellationToken token, int? audioBitrateKbps = null)
    {
        ArgumentNullException.ThrowIfNull(profile);
        var extension = profile.AudioCodec switch
        {
            "aac" => ".m4a",
            "pcm_s16le" => ".wav",
            "opus" => ".opus",
            _ => throw new NotSupportedException("导出预设的音频编码不受支持。"),
        };
        string target = targetStem + extension;
        // Preserve the original multi-track AAC bitrate unless the user provided an override.
        if (profile.AudioCodec == "aac") audioBitrateKbps ??= 256;
        await RunAsync(ffmpegPath, ["-v", "error", "-nostdin", "-f", "f32le", "-ar", "44100", "-ac", "2", "-i", source,
            "-af", "apad", "-t", durationSeconds.ToString("0.#########", CultureInfo.InvariantCulture),
            .. AudioEncodingArguments(profile, audioBitrateKbps), "-n", target], token).ConfigureAwait(false);
        await RunAsync(ffmpegPath, ["-v", "error", "-nostdin", "-xerror", "-protocol_whitelist", "file,pipe",
            "-i", target, "-map", "0:a:0", "-f", "null", "-"], token).ConfigureAwait(false);
        return target;
    }

    /// <summary>Copy the encoded video and audio streams into a final container.</summary>
    public Task RemuxAsync(string video, IReadOnlyList<(string Path, string Title)> tracks, string target,
        ExportProfile profile, CancellationToken token, int defaultTrack = 0)
    {
        ArgumentNullException.ThrowIfNull(profile);
        // Relative names keep a full matrix within Windows' command-line limit.
        string workingDirectory = Path.GetDirectoryName(Path.GetFullPath(video))!;
        List<string> args = ["-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-f", profile.Demuxer,
            "-i", Path.GetFileName(video)];
        foreach (var track in tracks)
            args.AddRange(["-protocol_whitelist", "file,pipe", "-i", Path.GetRelativePath(workingDirectory, Path.GetFullPath(track.Path))]);
        args.AddRange(["-map", "0:v:0"]);
        for (int i = 0; i < tracks.Count; i++)
            args.AddRange(["-map", $"{i + 1}:a:0", $"-metadata:s:a:{i}", $"title={tracks[i].Title}",
                $"-metadata:s:a:{i}", $"handler_name={tracks[i].Title}", $"-disposition:a:{i}", i == defaultTrack ? "default" : "0"]);
        args.AddRange(["-c:v", "copy", "-c:a", "copy"]);
        if (profile.SupportsFastStart) args.AddRange(["-movflags", "+faststart"]);
        args.AddRange(["-f", profile.Muxer, "-n", Path.GetFullPath(target)]);
        return RunAsync(ffmpegPath, args, token, workingDirectory);
    }

    /// <summary>Verify the final container, including all audio tracks and the remuxed video.</summary>
    public async Task<MediaFileInfo?> ProbeAsync(string path, ExportProfile profile, bool fullDecode, CancellationToken token)
    {
        ArgumentNullException.ThrowIfNull(profile);
        if (fullDecode)
        {
            // The libvpx alpha check already decodes every video frame with -xerror in strict mode.
            string map = profile.Muxer == "webm" && profile.HasAlpha ? "0:a" : "0";
            await RunAsync(ffmpegPath, ["-v", "error", "-nostdin", "-xerror", "-protocol_whitelist", "file,pipe",
                "-f", profile.Demuxer, "-i", path, "-map", map, "-f", "null", "-"], token).ConfigureAwait(false);
        }
        return await new FfmpegMediaProbe(ffprobePath).ProbeExportAsync(path, ffmpegPath, profile, fullDecode, token)
            .ConfigureAwait(false);
    }
}
