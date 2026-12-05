using System.Globalization;
using System.Text;
using System.Text.Json;
using static MakoKaraGenerator.Backend.Contracts.LeadInEditingCommandJson;

namespace MakoKaraGenerator.Backend.Contracts;

internal static class LeadInCommandJson
{
    internal const int MaximumSvgBytes = 64 * 1024;
    private const int MaximumMarkCount = 16;
    private static readonly JsonSerializerOptions StyleJson = new(JsonSerializerDefaults.Web);

    internal static bool IsType(string? type) => type is "orchestration.createLeadIn" or "orchestration.updateLeadIn"
        or "orchestration.deleteLeadIn" or "orchestration.setProgramLeadInStyle";

    internal static ProjectCommandDto Read(JsonElement root, string type)
    {
        if (type == "orchestration.setProgramLeadInStyle")
        {
            Fields(root, ["type", "branchId", "style"]);
            return new SetProgramLeadInStyleCommandDto(Text(root, "branchId"), Style(root.GetProperty("style")));
        }
        if (type == "orchestration.deleteLeadIn")
        {
            Fields(root, ["type", "branchId", "leadInId"]);
            return new DeleteOrchestrationLeadInCommandDto(Text(root, "branchId"), Text(root, "leadInId"));
        }

        Fields(root, ["type", "branchId", "leadInId", "name", "targetLineId", "durationUs", "enabled", "styleOverride"]);
        string? branch = Text(root, "branchId");
        string? id = Text(root, "leadInId");
        string? name = Text(root, "name", nullable: true);
        string? target = Text(root, "targetLineId");
        string duration = Microseconds(root, "durationUs");
        bool enabled = Boolean(root, "enabled");
        var style = root.GetProperty("styleOverride");
        var styleOverride = style.ValueKind == JsonValueKind.Null ? null : Style(style);
        return type == "orchestration.createLeadIn"
            ? new CreateOrchestrationLeadInCommandDto(branch, id, name, target, duration, enabled, styleOverride)
            : new UpdateOrchestrationLeadInCommandDto(branch, id, name, target, duration, enabled, styleOverride);
    }

    private static LeadInStyleSpecDto Style(JsonElement value)
    {
        Fields(value, ["placement", "retention", "shape", "animation", "appearance", "effects"]);
        var placement = value.GetProperty("placement");
        Fields(placement, ["position", "gapMode", "gapPx", "offsetXPx", "offsetYPx"]);
        var effects = value.GetProperty("effects");
        Fields(effects, ["participateInTextEffects", "syncSingingEmphasis"]);
        return new(
            new(Choice(placement, "position", ["InlinePrefix", "AboveStart", "AboveCenter"]),
                Choice(placement, "gapMode", ["Auto", "FixedPx"]),
                Number(placement, "gapPx"), Number(placement, "offsetXPx"), Number(placement, "offsetYPx")),
            Choice(value, "retention", ["StayWithLine", "DismissAtStart"]),
            Shape(value.GetProperty("shape")), Animation(value.GetProperty("animation")),
            Appearance(value.GetProperty("appearance")),
            new(Boolean(effects, "participateInTextEffects"), Boolean(effects, "syncSingingEmphasis")));
    }

    private static LeadInShapeSpecDto Shape(JsonElement value)
    {
        Fields(value, ["kind", "count", "sizeMode", "sizeRatio", "fixedSizePx", "spacingRatio", "heightRatio",
            "columnWidthRatio", "verticalAlign", "cornerRadiusRatio", "markTexts", "svgXml", "svgColorMode"]);
        string kind = Choice(value, "kind", ["VolumeBars", "Circle", "RoundedRect", "Capsule", "Diamond",
            "Star", "MusicNote", "Text", "CustomSvg"]);
        string? svgXml = Text(value, "svgXml", nullable: true);
        if (svgXml is not null && Encoding.UTF8.GetByteCount(svgXml) > MaximumSvgBytes)
            throw new StyleCommandBudgetExceededException();
        if (kind == "CustomSvg" ? string.IsNullOrWhiteSpace(svgXml) : svgXml is not null)
            throw new JsonException("仅CustomSvg可且必须提供非空svgXml。");
        var texts = value.GetProperty("markTexts");
        if (texts.ValueKind != JsonValueKind.Array || texts.GetArrayLength() > MaximumMarkCount)
            throw new JsonException("markTexts最多16项。");
        string[] markTexts = texts.EnumerateArray().Select(item => item.ValueKind == JsonValueKind.String
            ? item.GetString()! : throw new JsonException("前奏文字必须是字符串。")).ToArray();
        return new(kind, Integer(value, "count"), Choice(value, "sizeMode", ["Auto", "FixedPx"]),
            Number(value, "sizeRatio"), Number(value, "fixedSizePx"), Number(value, "spacingRatio"),
            Number(value, "heightRatio"), Number(value, "columnWidthRatio"),
            Choice(value, "verticalAlign", ["Top", "Center", "Bottom"]), Number(value, "cornerRadiusRatio"),
            markTexts, svgXml, Choice(value, "svgColorMode", ["SilhouetteStyle", "OriginalColor"]));
    }

    private static LeadInAnimationSpecDto Animation(JsonElement value)
    {
        Fields(value, ["mode", "direction", "flashCount", "flashDurationRatio", "flashMinOpacity",
            "flashTransitionRatio", "featherRatio", "extinguishTransitionRatio", "slideAngleDeg",
            "slideDistancePx", "waitingTimeUs", "timeOffsetUs"]);
        return new(Choice(value, "mode", ["BlinkThenStepFill", "BlinkThenWipeFill", "ExtinguishFade",
                "ExtinguishSlide", "BlinkThenErase", "DiscreteSteps"]),
            Choice(value, "direction", ["LeftToRight", "RightToLeft"]), Integer(value, "flashCount"),
            Number(value, "flashDurationRatio"), Number(value, "flashMinOpacity"), Number(value, "flashTransitionRatio"),
            Number(value, "featherRatio"), Number(value, "extinguishTransitionRatio"), Number(value, "slideAngleDeg"),
            Number(value, "slideDistancePx"), Microseconds(value, "waitingTimeUs"), Microseconds(value, "timeOffsetUs"));
    }

    private static LeadInAppearanceSpecDto Appearance(JsonElement value)
    {
        Fields(value, ["mode", "custom", "opacity"]);
        string mode = Choice(value, "mode", ["Auto", "Custom"]);
        var custom = value.GetProperty("custom");
        if (mode == "Custom" ? custom.ValueKind != JsonValueKind.Object : custom.ValueKind != JsonValueKind.Null)
            throw new JsonException("仅Custom外观可且必须提供custom对象。");
        SceneTextAppearanceDto? appearance = null;
        if (mode == "Custom")
        {
            Fields(custom, ["typography", "pending", "elapsed", "opacity"]);
            appearance = new(StyleCommandJson.Typography(custom.GetProperty("typography")),
                StyleCommandJson.Appearance(custom.GetProperty("pending")),
                StyleCommandJson.SungAppearance(custom.GetProperty("elapsed")), StyleCommandJson.Float(custom.GetProperty("opacity")));
        }
        return new(mode, appearance, StyleCommandJson.Float(value.GetProperty("opacity")));
    }

    private static string Choice(JsonElement value, string name, string[] allowed)
    {
        string text = Text(value, name)!;
        return allowed.Contains(text, StringComparer.Ordinal) ? text : throw new JsonException($"无效的{name}。");
    }

    private static double Number(JsonElement value, string name) => StyleCommandJson.Number(value.GetProperty(name));
    private static int Integer(JsonElement value, string name) => StyleCommandJson.Integer(value.GetProperty(name));
    private static bool Boolean(JsonElement value, string name) => value.GetProperty(name) switch
    {
        { ValueKind: JsonValueKind.True } => true,
        { ValueKind: JsonValueKind.False } => false,
        _ => throw new JsonException($"{name}必须是bool。"),
    };

    internal static string Microseconds(JsonElement value, string name)
    {
        string text = Text(value, name)!;
        return long.TryParse(text, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out _)
            ? text : throw new JsonException($"{name}必须是整数微秒字符串。");
    }

    internal static void Write(Utf8JsonWriter writer, ProjectCommandDto command, JsonSerializerOptions options)
    {
        writer.WriteStartObject();
        writer.WriteString("type", command.Type);
        switch (command)
        {
            case SetProgramLeadInStyleCommandDto value:
                writer.WriteString("branchId", value.BranchId);
                WriteStyle("style", value.Style);
                break;
            case CreateOrchestrationLeadInCommandDto value:
                Cue(value.BranchId, value.LeadInId, value.Name, value.TargetLineId, value.DurationUs, value.Enabled, value.StyleOverride);
                break;
            case UpdateOrchestrationLeadInCommandDto value:
                Cue(value.BranchId, value.LeadInId, value.Name, value.TargetLineId, value.DurationUs, value.Enabled, value.StyleOverride);
                break;
            case DeleteOrchestrationLeadInCommandDto value:
                writer.WriteString("branchId", value.BranchId);
                writer.WriteString("leadInId", value.LeadInId);
                break;
        }
        if (command.Target is not null) Value("target", command.Target);
        if (command.StartUs is not null) writer.WriteString("startUs", command.StartUs);
        if (command.EndUs is not null) writer.WriteString("endUs", command.EndUs);
        if (command.AnalysisJobId is not null) writer.WriteString("analysisJobId", command.AnalysisJobId);
        writer.WriteEndObject();

        void Value<T>(string name, T value)
        {
            writer.WritePropertyName(name);
            JsonSerializer.Serialize(writer, value, options);
        }
        void WriteStyle(string name, LeadInStyleSpecDto? value)
        {
            writer.WritePropertyName(name);
            JsonSerializer.Serialize(writer, value, StyleJson);
        }

        void Cue(string? branch, string? id, string? name, string? target, string? duration, bool? enabled, LeadInStyleSpecDto? style)
        {
            writer.WriteString("branchId", branch);
            writer.WriteString("leadInId", id);
            writer.WriteString("name", name);
            writer.WriteString("targetLineId", target);
            writer.WriteString("durationUs", duration);
            Value("enabled", enabled);
            WriteStyle("styleOverride", style);
        }
    }
}
