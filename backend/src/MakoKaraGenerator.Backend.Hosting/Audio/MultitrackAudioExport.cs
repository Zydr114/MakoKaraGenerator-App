using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>Plans shared audio dependencies before delegating exactly one silent video render.</summary>
public sealed class MultitrackAudioExport(AudioModelStore models, string stateRoot, string ffmpeg, string ffprobe, bool rubberBand)
{
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> CacheGates = new(StringComparer.Ordinal);
    private readonly AudioExportTools _tools = new(ffmpeg, ffprobe);
    public bool RubberBandAvailable { get; } = rubberBand;

    public AudioExportPlanDto Validate(AudioMatrixDto matrix)
    {
        var plan = AudioExportPlanner.Create(matrix);
        if (plan.StemShifts.Length > 0 && !RubberBandAvailable)
            throw new ArgumentException("升降调需要 Rubber Band R3 动态库或带 rubberband 滤镜的 FFmpeg，请安装后重启，或只选择原调。");
        foreach (string stage in plan.SeparationStages)
        {
            var model = models.Get(stage == "stage1" ? matrix.Stage1ModelId : matrix.Stage2ModelId, stage);
            if (!models.IsAvailable(model)) throw new ArgumentException($"请先下载或导入模型 {model.Name}。");
        }
        return plan;
    }

    public async Task<ExportReportDto> ExecuteAsync(IBackendExportExecutor video, ProjectSnapshot snapshot,
        BackendExportExecutionInput input, IProgress<BackendJobProgressDto>? progress,
        Action<BackendExportPreviewFrame>? preview, CancellationToken token)
    {
        var matrix = input.AudioMatrix ?? throw new ArgumentException("缺少音轨矩阵。");
        var plan = Validate(matrix);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        if (input.ResourcePolicy?.OperationTimeoutSeconds is { } timeout)
            deadline.CancelAfter(TimeSpan.FromSeconds(timeout));
        CancellationToken caller = token;
        token = deadline.Token;
        var audio = input.Audio ?? throw new ArgumentException("多音轨导出需要已授权的音频。");
        var framePlan = CompositionFramePlan.Create(snapshot.Composition.OutputDurationUs!.Value, snapshot.Composition.FrameRate);
        decimal seconds = (decimal)framePlan.TotalFrames * snapshot.Composition.FrameRate.Denominator / snapshot.Composition.FrameRate.Numerator;
        bool alpha = input.Format == "transparentProRes4444";
        string root = Path.Combine(stateRoot, "audio-export");
        Directory.CreateDirectory(root);
        ProjectDirectoryHandles.EnsurePathHasNoLinks(root);
        string work = Path.Combine(root, "task-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(work);
        try
        {
            progress?.Report(new("preparing-audio", 0, framePlan.TotalFrames));
            await VerifySourceAsync(audio, token).ConfigureAwait(false);
            var (sourceStems, separationDevice) = await PrepareStemsAsync(audio, matrix, plan, root, progress, framePlan.TotalFrames,
                input.ResourcePolicy?.MaxCompressedAudioDurationUs, token).ConfigureAwait(false);
            Dictionary<AudioStemShiftDto, string> stems = [];
            foreach (var (stem, path) in sourceStems) stems.Add(new(stem, 0), path);
            int operations = 0;
            foreach (var shift in plan.StemShifts)
            {
                token.ThrowIfCancellationRequested();
                string target = Path.Combine(work, $"pitch-{shift.Stem}-{shift.Semitones}.pcm");
                await _tools.PitchAsync(stems[new(shift.Stem, 0)], target, shift.Semitones, shift.Stem is "vocals" or "lead" or "backing", token).ConfigureAwait(false);
                stems.Add(shift, target);
                progress?.Report(new("pitching-audio", 0, framePlan.TotalFrames,
                    PhaseCompletedUnits: ++operations, PhaseTotalUnits: plan.StemShifts.Length));
            }
            Dictionary<string, (string Path, double Gain)> encoded = new(StringComparer.Ordinal);
            List<(string Path, string Title)> tracks = [];
            List<AudioExportTrackReportDto> trackReports = [];
            foreach (var track in plan.Tracks)
            {
                string key = AudioExportPlanner.RecipeKey(matrix, track);
                if (!encoded.TryGetValue(key, out var result))
                {
                    string mixed = Path.Combine(work, $"mix-{encoded.Count}.pcm");
                    var sources = AudioExportPlanner.Stems(matrix, track).Select(stem =>
                        (stems[new(stem.Stem, track.Semitones)], stem.Gain)).ToArray();
                    double gain = AudioExportTools.Mix(sources, mixed, token);
                    string encodedPath = Path.Combine(work, $"audio-{encoded.Count}{(alpha ? ".wav" : ".m4a")}");
                    await _tools.EncodeAsync(mixed, encodedPath, alpha, seconds, token).ConfigureAwait(false);
                    await _tools.VerifyAudioAsync(encodedPath, token).ConfigureAwait(false);
                    File.Delete(mixed);
                    result = (encodedPath, gain);
                    encoded.Add(key, result);
                    progress?.Report(new("mixing-audio", 0, framePlan.TotalFrames,
                        PhaseCompletedUnits: encoded.Count, PhaseTotalUnits: plan.AudioEncodeCount));
                }
                string title = Title(track);
                tracks.Add((result.Path, title));
                trackReports.Add(new(track.Recipe, track.Semitones, title, result.Gain));
            }
            await VerifySourceAsync(audio, token).ConfigureAwait(false);
            string verificationMode = WorkerExportContract.NormalizeVerificationMode(input.VerificationMode);
            bool fullDecode = verificationMode == WorkerExportContract.FullDecodeVerificationMode;
            string silent = Path.Combine(work, alpha ? "silent.mov" : "silent.mp4");
            // 完整解码验证直接作用于最终重新封装的成品文件，避免仅验证中间无声视频而漏检封装后成片或重复全解码。
            var silentInput = input with
            {
                CandidatePath = silent,
                IncludeAudio = false,
                Audio = null,
                AudioMatrix = null,
                VerificationMode = WorkerExportContract.FastVerificationMode,
            };
            var videoProgress = progress is null ? null : new VideoProgress(progress);
            ExportReportDto rendered = await video.ExecuteAsync(snapshot, silentInput, videoProgress, preview, token).ConfigureAwait(false);
            List<AudioExportFileDto> files = [];
            bool fileSet = matrix.OutputMode == "separateFiles";
            int defaultTrack = matrix.DefaultTrack is { } selectedDefault ? Array.IndexOf(plan.Tracks, selectedDefault) : 0;
            long size = 0;
            string? actualAudioDuration = null;
            int? decodedFrames = null;
            for (int index = 0; index < plan.OutputFileCount; index++)
            {
                token.ThrowIfCancellationRequested();
                string name = fileSet ? FormattableString.Invariant($"{index + 1:D2}-{plan.Tracks[index].Recipe}-{plan.Tracks[index].Semitones:+0;-0;0}") : "multitrack";
                name += alpha ? ".mov" : ".mp4";
                string target = fileSet ? Path.Combine(Path.GetDirectoryName(input.CandidatePath)!, name) : input.CandidatePath;
                var selected = fileSet ? [tracks[index]] : tracks;
                progress?.Report(new("remuxing", framePlan.TotalFrames, framePlan.TotalFrames,
                    PhaseCompletedUnits: index, PhaseTotalUnits: plan.OutputFileCount));
                int defaultIndex = fileSet ? 0 : defaultTrack;
                await _tools.RemuxAsync(silent, selected, target, token, defaultIndex).ConfigureAwait(false);
                (actualAudioDuration, decodedFrames) = await VerifyOutputAsync(
                    target, selected.Count, defaultIndex, rendered, framePlan.TotalFrames, seconds, fullDecode, token).ConfigureAwait(false);
                files.Add(new(name, new FileInfo(target).Length, await HashAsync(target, token).ConfigureAwait(false)));
                size = checked(size + files[^1].SizeBytes);
                CheckBudget(size, input.ResourcePolicy);
            }
            progress?.Report(new("prepared", framePlan.TotalFrames, framePlan.TotalFrames));
            return rendered with
            {
                AudioIncluded = true, AudioCodec = alpha ? "pcm_s16le" : "aac",
                AudioDurationUs = (new FileInfo(sourceStems["mix"]).Length / 8 * (Int128)1_000_000 / 44100).ToString(CultureInfo.InvariantCulture),
                ActualAudioDurationUs = actualAudioDuration, MediaSize = size,
                Sha256 = fileSet ? AudioExportFileSet.Hash(files) : files[0].Sha256,
                DecodedFrames = fullDecode ? decodedFrames : null,
                VerifiedPackets = fullDecode ? null : rendered.VerifiedPackets,
                StrictlyVerified = fullDecode,
                VerificationMode = verificationMode,
                AudioMatrix = new(matrix.OutputMode, plan, trackReports.ToArray(), files.ToArray(), matrix.DefaultTrack,
                    fileSet ? AudioExportFileSet.Version : null, SeparationDevice: separationDevice),
            };
        }
        catch (Exception error) when (!caller.IsCancellationRequested && deadline.IsCancellationRequested)
        { throw new RenderSessionFailureException("WorkerExportTimedOut", "多音轨导出超过任务期限。", innerException: error); }
        catch (Exception error) when (token.IsCancellationRequested && error is not OperationCanceledException)
        { throw new OperationCanceledException("多音轨导出已取消。", error, token); }
        finally { if (Directory.Exists(work)) Directory.Delete(work, recursive: true); }
    }

    private sealed class VideoProgress(IProgress<BackendJobProgressDto> target) : IProgress<BackendJobProgressDto>
    {
        public void Report(BackendJobProgressDto value)
        {
            // The outer task owns the final prepared state after remux and verification.
            if (value.Stage is "prepared" or "preparing-result") return;
            target.Report(value);
        }
    }

    private async Task<(Dictionary<string, string> Stems, string? SeparationDevice)> PrepareStemsAsync(BackendExportAudioGrant audio, AudioMatrixDto matrix, AudioExportPlanDto plan,
        string root, IProgress<BackendJobProgressDto>? progress, int frames, long? maximumDurationUs, CancellationToken token)
    {
        MdxModelDto[] required = plan.SeparationStages.Select(stage => models.Get(
            stage == "stage1" ? matrix.Stage1ModelId : matrix.Stage2ModelId, stage)).ToArray();
        foreach (var model in required) await models.VerifyAsync(model, token).ConfigureAwait(false);
        // Stage prefixes are cached independently so later recipes can reuse a completed first stage.
        string basis = audio.Sha256 + "/mdx-stft-ola-v3";
        Dictionary<string, string> stems = new(StringComparer.Ordinal);
        List<string> devices = [];
        for (int stage = -1; stage < required.Length; stage++)
        {
            var model = stage < 0 ? null : required[stage];
            if (model is not null) basis += "/" + JsonSerializer.Serialize(model);
            string[] names = stage switch { -1 => ["mix"], 0 => ["inst", "vocals"], _ => ["backing", "lead"] };
            string key = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(basis)));
            string target = Path.Combine(root, key);
            var gate = CacheGates.GetOrAdd(target, _ => new(1, 1));
            await gate.WaitAsync(token).ConfigureAwait(false);
            try
            {
                ProjectDirectoryHandles.EnsurePathHasNoLinks(target);
                if (Directory.Exists(target) && !await ValidCacheAsync(target, names, token).ConfigureAwait(false))
                    Directory.Delete(target, recursive: true);
                if (!Directory.Exists(target))
                {
                    string staging = Path.Combine(root, "cache-" + Guid.NewGuid().ToString("N"));
                    Directory.CreateDirectory(staging);
                    try
                    {
                        if (model is null)
                            await _tools.DecodeAsync(audio.Path, BackendAudioInputProfiles.GetInputFormat(audio.AudioProfile), Path.Combine(staging, "mix.pcm"), token).ConfigureAwait(false);
                        else
                        {
                            int primary = model.PrimaryStem == "Instrumental" ? 0 : 1;
                            string source = stems[stage == 0 ? "mix" : "vocals"];
                            await Task.Run(() => MdxSeparator.Separate(source, models.ModelPath(model), AudioModelStore.Definition(model),
                                Path.Combine(staging, names[primary] + ".pcm"), Path.Combine(staging, names[1 - primary] + ".pcm"),
                                (MdxSeparationProgress update) =>
                                {
                                    if (!devices.Contains(update.Device)) devices.Add(update.Device);
                                    progress?.Report(new(stage == 0 ? "separating-vocals" : "separating-lead", 0, frames,
                                        PhaseCompletedUnits: (int)(update.Fraction * 1000), PhaseTotalUnits: 1000,
                                        PhaseDevice: update.Device, PhaseStep: stage + 1, PhaseTotalSteps: required.Length,
                                        PhaseEtaSeconds: update.EtaSeconds));
                                }, Console.Error.WriteLine, token), token).ConfigureAwait(false);
                        }
                        var lengths = Directory.EnumerateFiles(staging, "*.pcm").Select(path => new FileInfo(path).Length).ToArray();
                        if (lengths.Length == 0 || lengths[0] == 0 || lengths[0] % 8 != 0 || lengths.Any(length => length != lengths[0]))
                            throw new IOException("分离缓存采样数不一致。");
                        if (audio.AudioProfile != BackendAudioInputProfiles.Pcm16Wave && maximumDurationUs is { } maximum
                            && (Int128)(lengths[0] / 8) * 1_000_000 > (Int128)maximum * 44100)
                            throw new IOException("分离来源音频时长超过部署配额。");
                        Dictionary<string, string> hashes = new(StringComparer.Ordinal);
                        foreach (string path in Directory.EnumerateFiles(staging, "*.pcm"))
                            hashes.Add(Path.GetFileName(path), await HashAsync(path, token).ConfigureAwait(false));
                        await File.WriteAllTextAsync(Path.Combine(staging, "manifest.json"), JsonSerializer.Serialize(hashes), token).ConfigureAwait(false);
                        token.ThrowIfCancellationRequested();
                        Directory.Move(staging, target);
                    }
                    finally { if (Directory.Exists(staging)) Directory.Delete(staging, recursive: true); }
                }
                foreach (string name in names) stems.Add(name, Path.Combine(target, name + ".pcm"));
                if (stage < 0 && audio.AudioProfile != BackendAudioInputProfiles.Pcm16Wave && maximumDurationUs is { } limit
                    && (Int128)(new FileInfo(stems["mix"]).Length / 8) * 1_000_000 > (Int128)limit * 44100)
                    throw new IOException("分离来源音频时长超过部署配额。");
            }
            finally { gate.Release(); }
        }
        progress?.Report(new("preparing-audio", 0, frames));
        return (stems, required.Length == 0 ? null : devices.Count == 0 ? "缓存复用" : string.Join(" / ", devices));
    }

    private static async Task<bool> ValidCacheAsync(string directory, string[] names, CancellationToken token)
    {
        string manifest = Path.Combine(directory, "manifest.json");
        if (!File.Exists(manifest)) return false;
        ProjectDirectoryHandles.EnsurePathHasNoLinks(manifest);
        Dictionary<string, string>? hashes;
        try { hashes = JsonSerializer.Deserialize<Dictionary<string, string>>(await File.ReadAllTextAsync(manifest, token).ConfigureAwait(false)); }
        catch (JsonException) { return false; }
        if (hashes is null || hashes.Count != names.Length || Directory.EnumerateDirectories(directory).Any()) return false;
        foreach (string name in names)
        {
            string file = name + ".pcm";
            string path = Path.Combine(directory, file);
            ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
            if (!hashes.TryGetValue(file, out string? hash) || !File.Exists(path)
                || await HashAsync(path, token).ConfigureAwait(false) != hash) return false;
        }
        return true;
    }

    private async Task<(string ActualAudioDurationUs, int? DecodedFrames)> VerifyOutputAsync(
        string path, int trackCount, int defaultTrack, ExportReportDto video, int expectedFrames, decimal seconds,
        bool fullDecode, CancellationToken token)
    {
        using var json = JsonDocument.Parse(await _tools.ProbeAsync(path, token).ConfigureAwait(false));
        var streams = json.RootElement.GetProperty("streams").EnumerateArray().ToArray();
        var picture = streams.Single(stream => stream.GetProperty("codec_type").GetString() == "video");
        var tracks = streams.Where(stream => stream.GetProperty("codec_type").GetString() == "audio").ToArray();
        if (tracks.Length != trackCount || picture.GetProperty("codec_name").GetString() != video.VideoCodec
            || picture.GetProperty("width").GetInt32() != video.Width || picture.GetProperty("height").GetInt32() != video.Height
            || picture.GetProperty("nb_read_packets").GetString() != (video.DecodedFrames ?? video.VerifiedPackets ?? video.ExpectedFrames).ToString(CultureInfo.InvariantCulture))
            throw new IOException("封装后视频帧计划或音轨数量不匹配。");
        decimal duration = 0;
        for (int index = 0; index < tracks.Length; index++)
        {
            var track = tracks[index];
            duration = decimal.Parse(track.GetProperty("duration").GetString()!, CultureInfo.InvariantCulture);
            if (Math.Abs(duration - seconds) > 0.05m
                || track.GetProperty("codec_name").GetString() != (video.HasAlpha ? "pcm_s16le" : "aac")
                || track.GetProperty("disposition").GetProperty("default").GetInt32() != (index == defaultTrack ? 1 : 0))
                throw new IOException("封装后音轨编码、时长或默认播放标记不符合导出计划。");
        }

        int? decodedFrames = null;
        if (fullDecode)
        {
            await _tools.VerifyAsync(path, token).ConfigureAwait(false);
            MediaFileInfo? decoded = await new FfmpegMediaProbe(ffprobe)
                .ProbeFileAsync(path, countFrames: true, forcedInputFormat: "mov", token)
                .ConfigureAwait(false);
            if (decoded?.Video?.DecodedFrameCount != expectedFrames)
                throw new IOException("封装后最终成片完整逐帧解码帧数不匹配。");
            decodedFrames = checked((int)decoded.Video.DecodedFrameCount.Value);
        }

        return (((long)(duration * 1_000_000)).ToString(CultureInfo.InvariantCulture), decodedFrames);
    }

    private static void CheckBudget(long size, WorkerExportResourcePolicy? policy)
    {
        if (policy?.MaxMediaBytes is { } maximum && size > maximum)
            throw new RenderSessionFailureException("WorkerExportArtifactBudgetExceeded", "多音轨导出产物超过部署配额。");
    }

    private static string Title(AudioMatrixTrackDto track)
    {
        string recipe = track.Recipe switch { "original" => "原唱", "backing" => "留和声伴奏", "instrumental" => "纯伴奏", _ => "弱导唱" };
        return recipe + " " + track.Semitones.ToString("+0;-0;原调", CultureInfo.InvariantCulture);
    }

    private static async Task VerifySourceAsync(BackendExportAudioGrant audio, CancellationToken token)
    {
        ProjectDirectoryHandles.EnsurePathHasNoLinks(audio.Path);
        if (new FileInfo(audio.Path).Length != audio.Size || await HashAsync(audio.Path, token).ConfigureAwait(false) != audio.Sha256)
            throw new IOException("多音轨导出音频固定身份不一致。");
    }

    private static async Task<string> HashAsync(string path, CancellationToken token)
    {
        await using FileStream source = new(path, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, useAsync: true);
        return Convert.ToHexStringLower(await SHA256.HashDataAsync(source, token).ConfigureAwait(false));
    }

}
