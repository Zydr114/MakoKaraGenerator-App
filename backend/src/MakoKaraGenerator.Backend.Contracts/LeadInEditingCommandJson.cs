using System.Text.Json;

namespace MakoKaraGenerator.Backend.Contracts;

internal static class LeadInEditingCommandJson
{
    internal static bool IsType(string? type) => type is "orchestration.setLeadInGeneration" or "orchestration.previewLeadInGeneration"
        or "orchestration.applyLeadInGeneration" or "orchestration.deleteLeadInAndExclude";

    internal static ProjectCommandDto Read(JsonElement root, string type)
    {
        string[] names = type switch
        {
            "orchestration.setLeadInGeneration" or "orchestration.previewLeadInGeneration" => ["type", "branchId", "settings"],
            "orchestration.applyLeadInGeneration" => ["type", "branchId", "settings", "selectedLineIds"],
            _ => ["type", "branchId", "leadInId"],
        };
        Fields(root, names);
        LeadInGenerationSettingsDto? settings = null;
        if (root.TryGetProperty("settings", out var configuration))
        {
            if (configuration.ValueKind == JsonValueKind.Null)
            { if (type != "orchestration.setLeadInGeneration") throw new JsonException("生成分析和应用需要完整settings。"); }
            else
            {
                Fields(configuration, ["includeOpening", "includeLongGaps", "gapThresholdUs", "durationUs", "excludedLineIds"]);
                if (configuration.GetProperty("includeOpening").ValueKind is not (JsonValueKind.True or JsonValueKind.False)
                    || configuration.GetProperty("includeLongGaps").ValueKind is not (JsonValueKind.True or JsonValueKind.False)) throw new JsonException("生成开关必须是bool。");
                settings = new(configuration.GetProperty("includeOpening").GetBoolean(), configuration.GetProperty("includeLongGaps").GetBoolean(),
                    LeadInCommandJson.Microseconds(configuration, "gapThresholdUs"), LeadInCommandJson.Microseconds(configuration, "durationUs"), Strings(configuration.GetProperty("excludedLineIds")));
            }
        }
        return type switch
        {
            "orchestration.setLeadInGeneration" => new SetLeadInGenerationCommandDto(Text(root, "branchId"), settings),
            "orchestration.previewLeadInGeneration" => new PreviewLeadInGenerationCommandDto(Text(root, "branchId"), settings),
            "orchestration.applyLeadInGeneration" => new ApplyLeadInGenerationCommandDto(Text(root, "branchId"), settings, Strings(root.GetProperty("selectedLineIds"))),
            _ => new DeleteLeadInAndExcludeCommandDto(Text(root, "branchId"), Text(root, "leadInId")),
        };
    }

    private static string[] Strings(JsonElement value)
    {
        if (value.ValueKind != JsonValueKind.Array || value.GetArrayLength() > 1000) throw new JsonException("身份列表最多1000项。");
        return value.EnumerateArray().Select(item => item.ValueKind == JsonValueKind.String ? item.GetString()! : throw new JsonException("身份必须是字符串。")).ToArray();
    }
    internal static string? Text(JsonElement root, string name, bool nullable = false)
    {
        var value = root.GetProperty(name);
        if (nullable && value.ValueKind == JsonValueKind.Null) return null;
        if (value.ValueKind != JsonValueKind.String) throw new JsonException("字段必须是字符串。");
        return value.GetString();
    }
    internal static void Fields(JsonElement root, string[] allowed)
    {
        if (root.ValueKind != JsonValueKind.Object) throw new JsonException("字段必须是对象。");
        HashSet<string> names = new(StringComparer.Ordinal);
        foreach (var property in root.EnumerateObject())
            if (!allowed.Contains(property.Name, StringComparer.Ordinal) || !names.Add(property.Name)) throw new JsonException("重复或未知字段。");
        if (names.Count != allowed.Length) throw new JsonException("必须显式提供全部字段。");
    }

    internal static void Write(Utf8JsonWriter writer, ProjectCommandDto command, JsonSerializerOptions options)
    {
        writer.WriteStartObject(); writer.WriteString("type", command.Type);
        switch (command)
        {
            case SetLeadInGenerationCommandDto v: Settings(v.BranchId, v.Settings); break;
            case PreviewLeadInGenerationCommandDto v: Settings(v.BranchId, v.Settings); break;
            case ApplyLeadInGenerationCommandDto v: Settings(v.BranchId, v.Settings); Value("selectedLineIds", v.SelectedLineIds); break;
            case DeleteLeadInAndExcludeCommandDto v: writer.WriteString("branchId", v.BranchId); writer.WriteString("leadInId", v.LeadInId); break;
        }
        if (command.Target is not null) Value("target", command.Target);
        if (command.StartUs is not null) writer.WriteString("startUs", command.StartUs);
        if (command.EndUs is not null) writer.WriteString("endUs", command.EndUs);
        if (command.AnalysisJobId is not null) writer.WriteString("analysisJobId", command.AnalysisJobId);
        writer.WriteEndObject();
        void Value<T>(string name, T value) { writer.WritePropertyName(name); JsonSerializer.Serialize(writer, value, options); }
        void Settings(string? branch, LeadInGenerationSettingsDto? value)
        {
            writer.WriteString("branchId", branch); writer.WritePropertyName("settings");
            if (value is null) { writer.WriteNullValue(); return; }
            writer.WriteStartObject(); writer.WriteBoolean("includeOpening", value.IncludeOpening); writer.WriteBoolean("includeLongGaps", value.IncludeLongGaps);
            writer.WriteString("gapThresholdUs", value.GapThresholdUs); writer.WriteString("durationUs", value.DurationUs);
            Value("excludedLineIds", value.ExcludedLineIds); writer.WriteEndObject();
        }
    }
}
