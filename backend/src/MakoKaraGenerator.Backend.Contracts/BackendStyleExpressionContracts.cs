using System.Text.Json;
using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record StyleExpressionEvaluateRequestDto(string Source, string ExpectedResult, StyleColorDto[][]? Scenarios = null);

public sealed record StyleExpressionDiagnosticDto(string Code, string Message, int Offset, int Length);

public sealed record StyleExpressionScenarioResultDto(bool Valid, StyleColorDto? Color, StyleGradientStopDto[]? Stops,
    bool FoldedToSolid, StyleExpressionDiagnosticDto[] Diagnostics);

public sealed record StyleExpressionEvaluateResponseDto(bool Valid, bool UsesPerformer,
    StyleExpressionDiagnosticDto[] Diagnostics, StyleExpressionScenarioResultDto[] Results);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record WorkshopSimulatedPerformersDto(string Mode, StyleColorDto[]? Colors = null);

public sealed class WorkshopSimulatedPerformersJsonConverter : JsonConverter<WorkshopSimulatedPerformersDto>
{
    public override WorkshopSimulatedPerformersDto Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        using var document = JsonDocument.ParseValue(ref reader);
        var fields = StyleCommandJson.OptionalFields(document.RootElement, ["mode"], "colors");
        var mode = StyleCommandJson.String(fields["mode"]);
        if (!fields.TryGetValue("colors", out var array) || array.ValueKind == JsonValueKind.Null) return new(mode);
        if (array.ValueKind != JsonValueKind.Array || array.GetArrayLength() > 16) throw new JsonException("最多支持 16 位模拟演唱者。");
        return new(mode, [.. array.EnumerateArray().Select(StyleCommandJson.Color)]);
    }

    public override void Write(Utf8JsonWriter writer, WorkshopSimulatedPerformersDto value, JsonSerializerOptions options)
    {
        writer.WriteStartObject();
        writer.WriteString("mode", value.Mode);
        if (value.Colors is { } colors)
        {
            writer.WritePropertyName("colors");
            JsonSerializer.Serialize(writer, colors, options);
        }
        writer.WriteEndObject();
    }
}
