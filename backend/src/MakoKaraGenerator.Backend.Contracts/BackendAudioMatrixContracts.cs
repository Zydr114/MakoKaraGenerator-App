using System.Text.Json.Serialization;
using System.Globalization;
using System.Text;

namespace MakoKaraGenerator.Backend.Contracts;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AudioMatrixTrackDto(string Recipe, int Semitones);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AudioMatrixDto(string OutputMode, AudioMatrixTrackDto[] Tracks,
    string Stage1ModelId = "uvr-inst-hq3", string Stage2ModelId = "uvr-kara2",
    double BackingGainDb = 0, double GuideGainDb = -18,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AudioMatrixTrackDto? DefaultTrack = null);

public sealed record AudioStemShiftDto(string Stem, int Semitones);
public sealed record AudioExportPlanDto(AudioMatrixTrackDto[] Tracks, string[] SeparationStages,
    AudioStemShiftDto[] StemShifts, int VideoRenderCount, int AudioEncodeCount, int OutputFileCount);
public sealed record AudioExportTrackReportDto(string Recipe, int Semitones, string Title, double MixGain);
public sealed record AudioExportFileDto(string FileName, long SizeBytes, string Sha256);
public sealed record AudioMatrixReportDto(string OutputMode, AudioExportPlanDto Plan,
    AudioExportTrackReportDto[] Tracks, AudioExportFileDto[] Files,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AudioMatrixTrackDto? DefaultTrack = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? FileSet = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SeparationDevice = null);

public static class AudioExportFileSet
{
    public const string ContentType = "application/vnd.makokara.video-set+json";
    public const string Version = "files-v1";

    public static string Hash(IEnumerable<AudioExportFileDto> files) => WorkerProtocol.ComputeSha256(Encoding.UTF8.GetBytes(
        string.Join('\n', files.Select(file => FormattableString.Invariant($"{file.FileName}\t{file.SizeBytes}\t{file.Sha256}")))));
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record MdxModelDto(string Id, string Name, string Sha256, int Nfft, int DimF, int DimT,
    double Compensation, string PrimaryStem, string Stage, string? DownloadUrl = null);
public sealed record AudioModelStateDto(MdxModelDto Model, bool Available, long SizeBytes);
public sealed record AudioModelsResponse(AudioModelStateDto[] Models);

/// <summary>Pure dependency planning shared by admission, UI inspection and execution.</summary>
public static class AudioExportPlanner
{
    // Historical plans are accepted only when validating previously persisted export reports.
    internal enum Routing { DirectMix, SplitVocals, SplitLead }

    public static AudioExportPlanDto Create(AudioMatrixDto matrix) => Create(matrix, Routing.DirectMix);

    internal static AudioExportPlanDto Create(AudioMatrixDto matrix, Routing routing)
    {
        ArgumentNullException.ThrowIfNull(matrix);
        if (matrix.OutputMode is not ("multitrack" or "separateFiles") || matrix.Tracks is not { Length: > 0 and <= 100 }
            || string.IsNullOrWhiteSpace(matrix.Stage1ModelId) || string.IsNullOrWhiteSpace(matrix.Stage2ModelId)
            || !double.IsFinite(matrix.BackingGainDb) || matrix.BackingGainDb is < -60 or > 6
            || !double.IsFinite(matrix.GuideGainDb) || matrix.GuideGainDb is < -60 or > 0
            || matrix.Tracks.Any(track => track is null || track.Recipe is not ("original" or "backing" or "instrumental" or "guide")
                || track.Semitones is < -12 or > 12))
            throw new ArgumentException("音轨矩阵需选择配方，调性为 -12 至 +12，和声增益为 -60 至 +6 dB，导唱增益为 -60 至 0 dB。");
        var tracks = matrix.Tracks.Distinct().ToArray();
        if (matrix.DefaultTrack is { } selected && (matrix.OutputMode != "multitrack" || !tracks.Contains(selected)))
            throw new ArgumentException("默认播放轨必须是单文件模式中已选中的音轨。");
        var dependencies = tracks.SelectMany(track => Stems(matrix, track, routing).Select(stem => new AudioStemShiftDto(stem.Stem, track.Semitones))).Distinct().ToArray();
        bool stage2 = dependencies.Any(item => item.Stem is "backing" or "lead");
        bool stage1 = dependencies.Any(item => item.Stem == "inst");
        return new(tracks, stage2 ? ["stage1", "stage2"] : stage1 ? ["stage1"] : [],
            dependencies.Where(item => item.Semitones != 0).ToArray(), 1,
            tracks.Select(track => RecipeKey(matrix, track, routing)).Distinct(StringComparer.Ordinal).Count(),
            matrix.OutputMode == "multitrack" ? 1 : tracks.Length);
    }

    public static IReadOnlyList<(string Stem, double Gain)> Stems(AudioMatrixDto matrix, AudioMatrixTrackDto track, bool legacy = false)
        => Stems(matrix, track, legacy ? Routing.SplitLead : Routing.DirectMix);

    private static List<(string Stem, double Gain)> Stems(AudioMatrixDto matrix, AudioMatrixTrackDto track, Routing routing)
    {
        if (track.Recipe == "original" && (track.Semitones == 0 || routing == Routing.DirectMix)) return [("mix", 1)];
        if (track.Recipe == "original")
            return routing == Routing.SplitLead ? [("inst", 1), ("backing", 1), ("lead", 1)] : [("inst", 1), ("vocals", 1)];
        List<(string Stem, double Gain)> result = [("inst", 1)];
        double backing = track.Recipe is "backing" or "guide" ? Gain(matrix.BackingGainDb) : 0;
        double lead = track.Recipe == "guide" ? Gain(matrix.GuideGainDb) : 0;
        if (routing != Routing.SplitLead && backing == lead)
        {
            if (backing > 0) result.Add(("vocals", backing));
            return result;
        }
        if (backing > 0) result.Add(("backing", backing));
        if (lead > 0) result.Add(("lead", lead));
        return result;
    }

    private static double Gain(double db) => db <= -60 ? 0 : Math.Pow(10, db / 20);

    public static string RecipeKey(AudioMatrixDto matrix, AudioMatrixTrackDto track, bool legacy = false) =>
        RecipeKey(matrix, track, legacy ? Routing.SplitLead : Routing.DirectMix);

    private static string RecipeKey(AudioMatrixDto matrix, AudioMatrixTrackDto track, Routing routing) =>
        track.Semitones.ToString(CultureInfo.InvariantCulture) + "/" + string.Join('/',
            Stems(matrix, track, routing).Select(item => item.Stem + "=" + item.Gain.ToString("G17", CultureInfo.InvariantCulture)));
}
