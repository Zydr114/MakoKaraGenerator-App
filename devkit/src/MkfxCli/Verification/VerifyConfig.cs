using System.Text.Json;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.Runtime.Hosting.Authoring;

namespace MakoKaraGenerator.MkfxCli.Verification;

internal sealed record VerifyConfig(
    int SchemaVersion,
    CanvasConfig Canvas,
    FixtureConfig Fixture,
    IReadOnlyList<VariantConfig> Variants,
    string? BaseDirectory);

internal sealed record CanvasConfig(int Width, int Height, int Fps)
{
    public MotionBlurSettings MotionBlur { get; init; } = new();
}

internal sealed record FixtureConfig(
    string Preset,
    string Background,
    string? Font,
    int FontSizePx,
    string AudioAnalysis,
    bool? Ruby,
    IReadOnlyList<CustomLineConfig>? CustomLines,
    string? Layout = null);

internal sealed record CustomLineConfig(
    string Text,
    long StartMs,
    long EndMs);

internal sealed record PreviewSegmentConfig(
    long? StartMs,
    long? DurationMs,
    long? CoverMs,
    string? Background);

internal sealed record VariantConfig(
    string Name,
    string ExportId,
    string Mount,
    string Binding,
    IReadOnlyList<TemplateMaterialSlot> MaterialSlots,
    string OverridesJson,
    long[] TimesUs,
    bool? Ruby,
    bool WithAudioAnalysis,
    string? PresetOverride,
    string? BackgroundOverride,
    ulong Seed,
    PreviewSegmentConfig? Preview,
    bool HasCustomLinesOverride = false,
    IReadOnlyList<CustomLineConfig>? CustomLinesOverride = null,
    string Subscription = "project",
    string? Layout = null,
    bool ExplicitTimes = false,
    bool SampleRubySegments = false);

internal static class VerifyConfigLoader
{
    private static readonly long[] DefaultTimesUs = [2_100_000, 3_250_000, 4_900_000, 6_400_000];
    private static readonly long[] ExitTimesUs = [2_250_000, 3_250_000, 4_900_000, 5_250_000, 6_400_000];
    private static readonly long[] RubyTimesUs = [2_180_000, 2_400_000, 3_120_000, 3_320_000, 4_900_000];

    private static MotionBlurSettings ParseMotionBlur(JsonObject? canvas)
    {
        if (canvas is null || !canvas.TryGetPropertyValue("motionBlur", out var value)) return new();
        const string message = "canvas.motionBlur 需要 enabled 布尔值、0 至 360 度 shutterAngle、1 至 16 的整数 sampleCount 和 Uniform 采样。";
        if (value is not JsonObject obj || obj.Any(pair => pair.Value is null
            || pair.Key is not ("enabled" or "shutterAngle" or "sampleCount" or "samplePattern")))
            throw new CliUsageException(message);
        try
        {
            MotionBlurSettings settings = new()
            {
                Enabled = obj["enabled"]?.GetValue<bool>() ?? false,
                ShutterAngle = obj["shutterAngle"]?.GetValue<double>() ?? 180,
                SampleCount = obj["sampleCount"]?.GetValue<int>() ?? 8,
            };
            if (!settings.IsValid || obj["samplePattern"] is { } pattern && pattern.GetValue<string>() != "Uniform")
                throw new CliUsageException(message);
            return settings;
        }
        catch (Exception error) when (error is InvalidOperationException or FormatException or OverflowException)
        {
            throw new CliUsageException(message);
        }
    }

    internal static VerifyConfig LoadFromFile(string path, EffectPackageDefinition definition)
    {
        string raw = File.ReadAllText(path);
        JsonObject root;
        try
        {
            root = JsonNode.Parse(raw, documentOptions: new JsonDocumentOptions { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true })?.AsObject()
                ?? throw new CliUsageException($"verify.json 根节点必须为 JSON 对象：{path}");
        }
        catch (CliUsageException) { throw; }
        catch (Exception ex)
        {
            throw new CliUsageException($"verify.json 解析失败 ({path})：{ex.Message}");
        }

        int schemaVersion = root["schemaVersion"]?.GetValue<int>() ?? 1;
        if (schemaVersion != 1)
            throw new CliUsageException($"不支持的 verify.json schemaVersion：{schemaVersion}（当前仅支持 1）。");

        JsonObject? canvasObj = root["canvas"]?.AsObject();
        var canvas = new CanvasConfig(
            Width: canvasObj?["width"]?.GetValue<int>() ?? 1280,
            Height: canvasObj?["height"]?.GetValue<int>() ?? 720,
            Fps: canvasObj?["fps"]?.GetValue<int>() ?? 30)
        { MotionBlur = ParseMotionBlur(canvasObj) };
        if (canvas.Width <= 0 || canvas.Height <= 0 || canvas.Fps <= 0)
            throw new CliUsageException("verify.json 中 canvas.width / height / fps 必须为正整数。");

        JsonObject? fixtureObj = root["fixture"]?.AsObject();
        List<CustomLineConfig>? customLines = null;
        if (fixtureObj?["customLines"] is JsonArray linesArray)
        {
            customLines = ParseCustomLines(linesArray, "fixture.customLines");
        }

        var fixture = new FixtureConfig(
            Preset: fixtureObj?["preset"]?.GetValue<string>() ?? DemoScene.Preset,
            Background: fixtureObj?["background"]?.GetValue<string>() ?? BackgroundPresetRenderer.Default,
            Font: fixtureObj?["font"]?.GetValue<string>(),
            FontSizePx: fixtureObj?["fontSizePx"]?.GetValue<int>() ?? 104,
            AudioAnalysis: fixtureObj?["audioAnalysis"]?.GetValue<string>() ?? "none",
            Ruby: fixtureObj?["ruby"]?.GetValue<bool>(),
            CustomLines: customLines,
            Layout: DemoScene.ParseLayout(fixtureObj?["layout"]?.GetValue<string>()));

        bool fixtureHasAudio = !string.Equals(fixture.AudioAnalysis, "none", StringComparison.OrdinalIgnoreCase);
        List<VariantConfig> variants = [];
        if (root["variants"] is JsonArray variantsArray && variantsArray.Count > 0)
        {
            foreach (JsonNode? vNode in variantsArray)
            {
                if (vNode is not JsonObject vo)
                    throw new CliUsageException("verify.json 中 variants 项必须为对象。");
                string name = vo["name"]?.GetValue<string>() ?? $"variant-{variants.Count + 1}";
                string exportId = vo["exportId"]?.GetValue<string>()
                    ?? definition.Exports.FirstOrDefault()?.Id
                    ?? throw new CliUsageException($"variant '{name}' 缺少 exportId，且包内没有任何导出。");

                var export = definition.Exports.FirstOrDefault(e => e.Id == exportId)
                    ?? throw new CliUsageException($"variant '{name}' 引用的 exportId 不存在：{exportId}");

                string defaultMount = export is EffectMaterialDefinition ? "material" : "instance";
                string mount = vo["mount"]?.GetValue<string>() ?? defaultMount;
                if (!mount.Equals(defaultMount, StringComparison.OrdinalIgnoreCase))
                    throw new CliUsageException($"variant '{name}' 的导出 '{exportId}' 需要 mount={defaultMount}。");

                string binding = (vo["binding"]?.GetValue<string>() ?? "project").ToLowerInvariant();
                if (binding is not ("project" or "branch" or "lines" or "line" or "tokens" or "token"))
                    throw new CliUsageException($"variant '{name}' 的 binding 需要 project、branch、lines 或 tokens。");
                string subscription = "project";
                if (export is EffectMaterialDefinition && (binding != "project" || vo.ContainsKey("subscription")))
                    throw new CliUsageException($"variant '{name}' 的材质仅支持工程样式，不接受局部 binding 或实例 subscription。");
                if (vo.TryGetPropertyValue("subscription", out var scope))
                {
                    if (scope is not JsonValue value || !value.TryGetValue<string>(out var kind)
                        || kind is not ("project" or "branch" or "boundSources"))
                        throw new CliUsageException($"variant '{name}' 的 subscription 需要 project、branch 或 boundSources。");
                    subscription = kind;
                }
                var materialSlots = MaterialSlotSelection.Scenario(export, vo);

                string overridesJson = vo["overrides"] is JsonObject ov ? ov.ToJsonString() : "{}";

                long[] timesUs;
                if (vo["timesMs"] is JsonArray timesArr && timesArr.Count > 0)
                {
                    timesUs = [.. timesArr.Select(t => checked((t?.GetValue<long>() ?? 0L) * 1000L))];
                }
                else
                {
                    timesUs = definition.Contents.LineExitDurationUs > 0 ? ExitTimesUs : DefaultTimesUs;
                }

                bool? ruby = vo["ruby"]?.GetValue<bool>() ?? fixture.Ruby;
                bool withAudio = vo["audioAnalysis"] is not null
                    ? !string.Equals(vo["audioAnalysis"]!.GetValue<string>(), "none", StringComparison.OrdinalIgnoreCase)
                    : (vo["withAudioAnalysis"]?.GetValue<bool>() ?? fixtureHasAudio);
                string? presetOverride = vo["preset"]?.GetValue<string>();
                string? bgOverride = vo["background"]?.GetValue<string>();
                ulong seed = vo["seed"]?.GetValue<ulong>() ?? 7UL;

                bool hasCustomLinesOverride = vo.ContainsKey("customLines");
                List<CustomLineConfig>? variantCustomLines = null;
                if (hasCustomLinesOverride && vo["customLines"] is JsonNode customLinesNode)
                {
                    if (customLinesNode is JsonArray variantLinesArr)
                    {
                        variantCustomLines = ParseCustomLines(variantLinesArr, $"variants[{name}].customLines");
                    }
                    else
                    {
                        throw new CliUsageException($"variants[{name}].customLines 必须为数组或 null。");
                    }
                }

                PreviewSegmentConfig? preview = null;
                if (vo["preview"] is JsonObject po)
                {
                    preview = new PreviewSegmentConfig(
                        StartMs: po["startMs"]?.GetValue<long>(),
                        DurationMs: po["durationMs"]?.GetValue<long>(),
                        CoverMs: po["coverMs"]?.GetValue<long>(),
                        Background: po["background"]?.GetValue<string>());
                }

                variants.Add(new VariantConfig(
                    Name: name,
                    ExportId: exportId,
                    Mount: mount,
                    Binding: binding,
                    MaterialSlots: materialSlots,
                    OverridesJson: overridesJson,
                    TimesUs: timesUs,
                    Ruby: ruby,
                    WithAudioAnalysis: withAudio,
                    PresetOverride: presetOverride,
                    BackgroundOverride: bgOverride,
                    Seed: seed,
                    Preview: preview,
                    HasCustomLinesOverride: hasCustomLinesOverride,
                    CustomLinesOverride: variantCustomLines,
                    Subscription: subscription,
                    Layout: DemoScene.ParseLayout(vo["layout"]?.GetValue<string>()),
                    ExplicitTimes: vo["timesMs"] is JsonArray { Count: > 0 }));
            }
        }
        else
        {
            // 若 verify.json 仅配置了 canvas/fixture 而未写 variants，自动从导出推导默认变体
            var auto = BuildAutomatic(definition);
            variants.AddRange(auto.Variants.Select(v => v with
            {
                Ruby = v.Ruby ?? fixture.Ruby,
                WithAudioAnalysis = v.WithAudioAnalysis || fixtureHasAudio,
            }));
        }

        return new VerifyConfig(schemaVersion, canvas, fixture, variants, Path.GetDirectoryName(Path.GetFullPath(path)));
    }

    private static List<CustomLineConfig> ParseCustomLines(JsonArray linesArray, string fieldPath)
    {
        List<CustomLineConfig> result = [];
        foreach (JsonNode? lineNode in linesArray)
        {
            if (lineNode is not JsonObject lo)
                throw new CliUsageException($"{fieldPath} 的每一项必须为对象。");
            string text = lo["text"]?.GetValue<string>() ?? throw new CliUsageException($"{fieldPath} 缺少 text。");
            long startMs = lo["startMs"]?.GetValue<long>() ?? throw new CliUsageException($"{fieldPath} 缺少 startMs。");
            long endMs = lo["endMs"]?.GetValue<long>() ?? throw new CliUsageException($"{fieldPath} 缺少 endMs。");
            if (endMs <= startMs)
                throw new CliUsageException($"{fieldPath} 时间区间无效：{text} ({startMs}..{endMs})");
            result.Add(new CustomLineConfig(text, startMs, endMs));
        }
        return result;
    }

    internal static VerifyConfig BuildAutomatic(EffectPackageDefinition definition)
    {
        var canvas = new CanvasConfig(1280, 720, 30);
        var fixture = new FixtureConfig(
            Preset: DemoScene.Preset,
            Background: BackgroundPresetRenderer.Default,
            Font: "embedded",
            FontSizePx: 104,
            AudioAnalysis: "none",
            Ruby: null,
            CustomLines: null);

        List<VariantConfig> variants = [];
        bool hasLineExit = definition.Contents.LineExitDurationUs > 0;
        bool hasAudioParam = definition.Parameters.Any(p =>
            p.Id.Contains("bpm", StringComparison.OrdinalIgnoreCase)
            || p.Id.Contains("beat", StringComparison.OrdinalIgnoreCase)
            || p.Id.Contains("audio", StringComparison.OrdinalIgnoreCase)
            || p.Id.Contains("bass", StringComparison.OrdinalIgnoreCase));

        long[] baseTimes = hasLineExit ? ExitTimesUs : DefaultTimesUs;
        var primary = definition.Exports.FirstOrDefault(e => e is EffectControllerDefinition)
            ?? definition.Exports.FirstOrDefault(e => e is EffectGraphDefinition)
            ?? definition.Exports.FirstOrDefault();

        if (primary is null)
            throw new InvalidOperationException("效果包未声明任何 exports，无法自动构建验证场景。");

        string primaryMount = primary is EffectMaterialDefinition ? "material" : "instance";
        var primarySlots = MaterialSlotSelection.Scenario(primary);

        variants.Add(new VariantConfig(
            Name: "default",
            ExportId: primary.Id,
            Mount: primaryMount,
            Binding: "project",
            MaterialSlots: primarySlots,
            OverridesJson: "{}",
            TimesUs: baseTimes,
            Ruby: null,
            WithAudioAnalysis: false,
            PresetOverride: null,
            BackgroundOverride: null,
            Seed: 7UL,
            Preview: null));

        // 使用已解析的实际能力，兼顾启用的可选能力，不为未获授的分支添加场景。
        if (primary is EffectControllerDefinition controller && controller.Capabilities.Any(r => r is
            "cluster.affine" or "cluster.warp" or "cluster.opacity" or "line.opacity" or "timeline.events.v2"
            or "cluster.font" or "token.typography" or "typography.read" or "cluster.glyph" or "cluster.style"
            or "sweep.mask" or "visuals.attachment"))
        {
            variants.Add(new VariantConfig(
                Name: "with-ruby",
                ExportId: primary.Id,
                Mount: primaryMount,
                Binding: "project",
                MaterialSlots: primarySlots,
                OverridesJson: "{}",
                TimesUs: hasLineExit ? ExitTimesUs : RubyTimesUs,
                Ruby: true,
                WithAudioAnalysis: false,
                PresetOverride: null,
                BackgroundOverride: null,
                Seed: 7UL,
                Preview: null,
                SampleRubySegments: true));
        }

        if (hasAudioParam)
        {
            variants.Add(new VariantConfig(
                Name: "analyzed-audio",
                ExportId: primary.Id,
                Mount: primaryMount,
                Binding: "project",
                MaterialSlots: primarySlots,
                OverridesJson: "{}",
                TimesUs: baseTimes,
                Ruby: null,
                WithAudioAnalysis: true,
                PresetOverride: null,
                BackgroundOverride: null,
                Seed: 7UL,
                Preview: null));
        }

        // 若混合包还导出独立材质，额外验证独立材质模式
        foreach (var mat in definition.Exports.OfType<EffectMaterialDefinition>())
        {
            if (mat.Id == primary.Id) continue;
            variants.Add(new VariantConfig(
                Name: $"material-{mat.Id}",
                ExportId: mat.Id,
                Mount: "material",
                Binding: "project",
                MaterialSlots: MaterialSlotSelection.Scenario(mat),
                OverridesJson: "{}",
                TimesUs: DefaultTimesUs,
                Ruby: null,
                WithAudioAnalysis: false,
                PresetOverride: null,
                BackgroundOverride: null,
                Seed: 7UL,
                Preview: null));
        }

        return new VerifyConfig(1, canvas, fixture, variants, null);
    }
}
