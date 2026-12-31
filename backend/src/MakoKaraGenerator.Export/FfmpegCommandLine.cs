using System.Globalization;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Export;

/// <summary>
/// 把强类型请求翻译成 FFmpeg 参数（docs/roadmap.md §10 的 <c>EXPORT-02</c>、<c>EXPORT-03</c>、
/// <c>EXPORT-05</c>、<c>EXPORT-06</c>）。
/// </summary>
/// <remarks>
/// <para>
/// 单独抽成一层是为了<b>可测</b>：参数拼错是这类代码最常见的故障，而它的期望值是一串确定的字符串，
/// 不需要真的跑一遍编码器就能断言（见 <c>FfmpegCommandLineTests</c>）。
/// </para>
/// <para>
/// 输入路径固定为 <c>pipe:0</c> 的裸 BGRA 帧。渲染管线产出的是<b>预乘</b> BGRA（ADR-0021），
/// 而 ffmpeg 的 <c>bgra</c> 指的是<b>直乘</b>（straight）Alpha，两者在全不透明时数值相同、
/// 一旦有半透明就不同。因此透明输出在写帧前必须反预乘（<c>AlphaFrameConverter</c>），
/// 否则半透明歌词会被二次压暗。不透明成片里每像素 Alpha 都是 255，这一步是恒等变换。
/// </para>
/// </remarks>
internal static class FfmpegCommandLine
{
    /// <summary>裸像素输入的像素格式名。</summary>
    internal const string RawPixelFormat = "bgra";

    /// <summary>拼出一次视频编码的完整参数表。</summary>
    /// <param name="request">编码请求。</param>
    /// <returns>参数表（不含可执行文件名）。</returns>
    /// <exception cref="ArgumentNullException"><paramref name="request"/> 为 <see langword="null"/> 时抛出。</exception>
    internal static IReadOnlyList<string> BuildVideoEncoding(VideoEncodingRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);

        bool withAudio = !string.IsNullOrWhiteSpace(request.AudioPath);
        ExportProfile profile = request.Format.Profile();
        bool hardware = profile.SupportsHardware && request.VideoEncoder != ExportVideoEncoder.Software;

        List<string> arguments =
        [
            "-hide_banner",

            // 我们只用 stdin 喂帧：不让 ffmpeg 去抢终端的标准输入。
            "-nostdin",
            "-loglevel",
            "warning",
        ];

        if (hardware && request.VideoEncoder == ExportVideoEncoder.Vaapi)
            arguments.AddRange(["-vaapi_device", request.VaapiDevicePath ?? HardwareEncoderProbe.TryFindLinuxVaapiDevice()]);

        bool nv12Input = !profile.HasAlpha && request.InputPixelFormat == PixelFormat.Nv12;
        string rawPixelFormat = nv12Input ? "nv12" : RawPixelFormat;

        arguments.AddRange([
            // EXPORT-03：固定帧率的裸帧输入。
            "-f",
            "rawvideo",
            "-pix_fmt",
            rawPixelFormat,
            "-s",
            string.Create(CultureInfo.InvariantCulture, $"{request.Width}x{request.Height}"),
            "-r",
            request.FrameRate.ToString(),
            "-i",
            "pipe:0",
        ]);

        if (withAudio) AddAudioInput(arguments, request);

        arguments.AddRange(["-map", "0:v:0"]);
        if (withAudio) arguments.AddRange(["-map", "1:a:0"]);

        arguments.AddRange(hardware
            ? HardwareEncodingArguments(profile, request.VideoEncoder, request.Quality.Quality, nv12Input, request.EncodingOptions)
            : SoftwareVideoEncoding(request).Arguments);
        if (profile.VideoCodec == "hevc") arguments.AddRange(["-tag:v", "hvc1"]);
        if (withAudio) AddAudioEncoding(arguments, request);

        AddOutput(arguments, request, reportProgress: true);
        return arguments;
    }

    // 参数与报告取自同一套编码器设置，固定质量的编码器不继承 x264 的 CRF。
    internal static (string[] Arguments, string Description) SoftwareVideoEncoding(VideoEncodingRequest request)
    {
        var profile = request.Format.Profile();
        var preset = request.Quality;
        string codec = profile.SoftwareEncoder;
        string pixels = profile.PixelFormat;
        if (codec == "prores_ks")
            return (["-c:v", codec, "-profile:v", "4444", "-pix_fmt", pixels, "-vendor", "apl0"],
                $"{codec} / profile 4444 / {pixels} / vendor apl0");
        if (codec == "qtrle")
            return (["-c:v", codec, "-pix_fmt", pixels], $"{codec} / {pixels}");

        var options = request.EncodingOptions;
        int crf = options?.QualityValue ?? (codec, preset.Quality) switch
        {
            ("libx264", _) => preset.Crf,
            ("libx265", ExportQuality.Draft) => 28,
            ("libx265", ExportQuality.Standard) => 23,
            ("libx265", ExportQuality.High) => 18,
            ("libvpx-vp9", ExportQuality.Draft) => 30,
            ("libvpx-vp9", ExportQuality.Standard) => 20,
            ("libvpx-vp9", ExportQuality.High) => 14,
            _ => throw new NotSupportedException($"未实现视频编码器 {codec}。"),
        };

        List<string> args = ["-c:v", codec, "-pix_fmt", pixels];
        string description;
        if (options?.VideoBitrateKbps is { } bitrate)
        {
            args.AddRange(["-b:v", FormattableString.Invariant($"{bitrate}k")]);
            description = FormattableString.Invariant($"{codec} {bitrate} kb/s");
        }
        else
        {
            args.AddRange(["-crf", crf.ToString(CultureInfo.InvariantCulture)]);
            if (codec == "libvpx-vp9") args.AddRange(["-b:v", "0"]);
            description = FormattableString.Invariant($"{codec} CRF {crf}");
        }

        string speed = options?.SpeedPreset ?? preset.EncoderPreset;
        if (codec == "libvpx-vp9")
        {
            string cpuUsed = speed switch
            {
                "fast" => "5",
                "medium" => "3",
                "slow" => "1",
                _ => throw new ArgumentOutOfRangeException(nameof(request)),
            };
            args.AddRange(["-row-mt", "1", "-cpu-used", cpuUsed]);
            return ([.. args], $"{description} / cpu-used {cpuUsed} / {pixels}");
        }
        args.AddRange(["-preset", speed]);
        return ([.. args], $"{description} / preset {speed}");
    }

    internal static int HardwareQp(ExportQuality quality) => quality switch
    {
        ExportQuality.Draft => 26,
        ExportQuality.Standard => 20,
        ExportQuality.High => 16,
        _ => throw new ArgumentOutOfRangeException(nameof(quality), quality, "未知的导出质量档位。"),
    };

    /// <summary>拼出零拷贝视频流与音轨的 <c>-c:v copy</c> 极速封装参数表。</summary>
    internal static IReadOnlyList<string> BuildAudioRemux(VideoEncodingRequest request, string videoInputPath)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentException.ThrowIfNullOrWhiteSpace(videoInputPath);
        if (string.IsNullOrWhiteSpace(request.AudioPath))
            throw new ArgumentException("无音轨时不需要封装合并。", nameof(request));

        List<string> arguments =
        [
            "-hide_banner",
            "-nostdin",
            "-loglevel",
            "warning",
            "-i",
            videoInputPath,
        ];

        AddAudioInput(arguments, request);
        arguments.AddRange(["-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy"]);
        AddAudioEncoding(arguments, request);
        AddOutput(arguments, request, reportProgress: false);
        return arguments;
    }

    private static void AddAudioInput(List<string> arguments, VideoEncodingRequest request)
    {
        if (request.AudioInputFormat is { } inputFormat)
        {
            if (inputFormat is "mp3" or "flac")
            {
                arguments.Insert(0, "-xerror");
                arguments.AddRange(["-err_detect", "explode"]);
            }
            arguments.AddRange(["-protocol_whitelist", "file,pipe", "-f", inputFormat]);
        }
        arguments.AddRange(["-i", request.AudioPath!]);
    }

    private static void AddAudioEncoding(List<string> arguments, VideoEncodingRequest request)
    {
        var profile = request.Format.Profile();
        int? bitrate = request.EncodingOptions?.AudioBitrateKbps;
        var plan = AudioEncodingPlan.Resolve(profile, request.AudioPlan, bitrate);
        if (plan.Copy) arguments.AddRange(["-c:a", "copy"]);
        else arguments.AddRange(AudioExportTools.AudioEncodingArguments(profile, bitrate));

        if (request.NormalizeAudioDuration) arguments.AddRange(["-af", "apad"]);
        else if (request.AudioInputFormat is null) arguments.Add("-shortest");

        // 按帧计划裁切音轨尾部，分数帧率不经过 double 换算。
        decimal durationSeconds = (decimal)request.TotalFrames * request.FrameRate.Denominator
            / request.FrameRate.Numerator;
        arguments.AddRange(["-t", durationSeconds.ToString("0.#########", CultureInfo.InvariantCulture)]);
    }

    private static void AddOutput(List<string> arguments, VideoEncodingRequest request, bool reportProgress)
    {
        var profile = request.Format.Profile();
        if (profile.SupportsFastStart) arguments.AddRange(["-movflags", "+faststart"]);
        if (reportProgress) arguments.AddRange(["-progress", "pipe:1", "-nostats"]);
        if (request.MaximumOutputBytes is { } maximum)
        {
            // FFmpeg 会把接近 Int64 上限的 -fs 先读为 double，舍入到 2^63 后拒绝启动。
            // 无法表示时保留其默认上限，最终产物仍按未加余量的原始字节上限验收。
            const long margin = 64L * 1024;
            long limit = Math.Min(maximum, long.MaxValue - margin) + margin;
            if ((double)limit < (double)long.MaxValue)
                arguments.AddRange(["-fs", limit.ToString(CultureInfo.InvariantCulture)]);
        }

        arguments.AddRange(["-f", profile.Muxer, request.Overwrite ? "-y" : "-n", request.OutputPath]);
    }

    internal static string HardwareCodecName(ExportProfile profile, ExportVideoEncoder encoder) => encoder switch
    {
        ExportVideoEncoder.Nvenc => profile.VideoCodec + "_nvenc",
        ExportVideoEncoder.Vaapi => profile.VideoCodec + "_vaapi",
        ExportVideoEncoder.Qsv => profile.VideoCodec + "_qsv",
        ExportVideoEncoder.Amf => profile.VideoCodec + "_amf",
        _ => throw new ArgumentOutOfRangeException(nameof(encoder), encoder, "需要已选定的硬件编码器。"),
    };

    internal static string[] HardwareEncodingArguments(ExportProfile profile, ExportVideoEncoder encoder,
        ExportQuality quality, bool nv12Input = false, ExportEncodingOptions? options = null)
    {
        string qp = (options?.QualityValue ?? HardwareQp(quality)).ToString(CultureInfo.InvariantCulture);
        string speed = options?.SpeedPreset ?? ExportQualityPreset.For(quality).EncoderPreset;
        (string nvencPreset, string qsvPreset, string amfQuality) = speed switch
        {
            "fast" => ("p3", "veryfast", "speed"),
            "medium" => ("p5", "medium", "balanced"),
            "slow" => ("p6", "slower", "quality"),
            _ => throw new ArgumentOutOfRangeException(nameof(options)),
        };
        string codec = HardwareCodecName(profile, encoder);
        string pixels = nv12Input ? "nv12" : profile.PixelFormat;
        string[] rateControl;
        if (options?.VideoBitrateKbps is { } bitrate)
        {
            string value = FormattableString.Invariant($"{bitrate}k");
            rateControl = encoder switch
            {
                ExportVideoEncoder.Nvenc => ["-rc", "vbr", "-b:v", value],
                ExportVideoEncoder.Amf => ["-rc", "vbr_peak", "-b:v", value],
                _ => ["-b:v", value],
            };
        }
        else
        {
            rateControl = encoder switch
            {
                ExportVideoEncoder.Nvenc => ["-rc", "vbr", "-cq", qp, "-b:v", "0"],
                ExportVideoEncoder.Vaapi => ["-qp", qp],
                ExportVideoEncoder.Qsv => ["-global_quality", qp],
                ExportVideoEncoder.Amf => ["-rc", "cqp", "-qp_i", qp, "-qp_p", qp],
                _ => throw new ArgumentOutOfRangeException(nameof(encoder)),
            };
        }
        return encoder switch
        {
            ExportVideoEncoder.Nvenc => ["-c:v", codec, "-pix_fmt", pixels, .. rateControl, "-preset", nvencPreset],
            ExportVideoEncoder.Vaapi => ["-vf", nv12Input ? "hwupload" : "format=nv12,hwupload", "-c:v", codec, .. rateControl],
            ExportVideoEncoder.Qsv => ["-c:v", codec, "-pix_fmt", "nv12", .. rateControl, "-preset", qsvPreset],
            ExportVideoEncoder.Amf => ["-c:v", codec, "-pix_fmt", pixels, .. rateControl, "-quality", amfQuality],
            _ => throw new ArgumentOutOfRangeException(nameof(encoder), encoder, "需要已选定的硬件编码器。"),
        };
    }

    /// <summary>把参数表拼成一行可读文本，用于日志。</summary>
    /// <param name="executablePath">可执行文件路径。</param>
    /// <param name="arguments">参数表。</param>
    /// <returns>安全摘要：只含参数，不含任何环境变量或凭证。</returns>
    /// <exception cref="ArgumentNullException">任一参数为 <see langword="null"/> 时抛出。</exception>
    internal static string Describe(string executablePath, IReadOnlyList<string> arguments)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(executablePath);
        ArgumentNullException.ThrowIfNull(arguments);

        return string.Join(' ', [executablePath, .. arguments]);
    }
}
