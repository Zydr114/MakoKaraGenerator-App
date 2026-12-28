using System.Globalization;
using System.Text.Json;

namespace MakoKaraGenerator.Backend.Contracts;

internal static partial class OrchestrationPropertiesCommandJson
{
    private static ProjectOrchestrationPlacementDto Placement(Dictionary<string, JsonElement> geometry)
    {
        var p = Object(Required(geometry, "placement"), ["x", "y", "anchor", "rotationDegrees", "scale"]);
        return new(Number(p, "x"), Number(p, "y"), Named(p, "anchor", ["Center", "TopLeft", "TopCenter", "BottomRight", "LeftCenter", "RightCenter"]),
            Number(p, "rotationDegrees"), Positive(p, "scale"));
    }

    private static ProjectOrchestrationReferenceRectDto ReferenceRect(Dictionary<string, JsonElement> geometry)
    {
        var rect = Object(Required(geometry, "referenceRect"), ["widthRatio", "heightRatio"]);
        return new(Positive(rect, "widthRatio"), Positive(rect, "heightRatio"));
    }

    private static StackLayoutSpecDto Stack(JsonElement value)
    {
        var fields = Object(value, ["direction", "mainAlign", "crossAlign", "gapPx", "paddingPx"]);
        string[] align = ["Start", "Center", "End"];
        return new(Named(fields, "direction", ["Vertical", "Horizontal"]), Named(fields, "mainAlign", align),
            Named(fields, "crossAlign", align), Number(fields, "gapPx"), Number(fields, "paddingPx"));
    }

    private static SongFieldDto Field(JsonElement value)
    {
        var f = Object(value, ["id", "name", "value"]);
        return new(Text(f, "id"), Text(f, "name"), Required(f, "value") is { ValueKind: JsonValueKind.String } text
            ? text.GetString()! : throw new JsonException("value 必须是字符串。"));
    }

    private static TextBlockEditDto BlockEdit(JsonElement value)
    {
        var f = Object(value, ["id", "name", "parentId", "placement", "referenceRect", "textBlock", "initialPreset"]);
        var block = Object(Required(f, "textBlock"), ["enabled", "timing", "layout", "rows", "style"]);
        var timing = Object(Required(block, "timing"), ["mode", "startUs", "endUs", "startOffsetUs", "endOffsetUs"]);
        TextBlockTimingDto range = new(Named(timing, "mode", ["BeforeFirstVisible", "BeforeFirstSung", "FullDuration", "AfterLastSung", "Custom"]),
            Time(timing, "startUs"), Time(timing, "endUs"), Offset(timing, "startOffsetUs"), Offset(timing, "endOffsetUs"));
        return new(Text(f, "id"), Text(f, "name"), Required(f, "parentId").ValueKind == JsonValueKind.Null ? null : Text(f, "parentId"),
            Placement(f), ReferenceRect(f), new(Boolean(block, "enabled"), range, Stack(Required(block, "layout")),
                Items(block, "rows", 256, Row), Style(block)),
            f.TryGetValue("initialPreset", out var preset) && preset.ValueKind != JsonValueKind.Null
                ? Named(f, "initialPreset", ["intro", "corner", "credits", "blank"]) : null);
    }

    private static TextBlockRowDto Row(JsonElement value)
    {
        var row = Object(value, ["id", "hideWhenEmpty", "spaceAfterPx", "spans", "style"]);
        return new(Text(row, "id"), Boolean(row, "hideWhenEmpty"), Number(row, "spaceAfterPx"), Items(row, "spans", 128, Span), Style(row));
    }

    private static TextBlockSpanDto Span(JsonElement value)
    {
        var span = Object(value, ["id", "fieldId", "text", "style"]);
        string? Optional(string key) => span.TryGetValue(key, out var item) && item.ValueKind != JsonValueKind.Null
            ? item.ValueKind == JsonValueKind.String ? item.GetString() : throw new JsonException(key + " 必须为字符串或 null。") : null;
        string? field = Optional("fieldId"), literal = Optional("text");
        if ((field is null) == (literal is null)) throw new JsonException("fieldId 和 text 必须二选一。");
        return new(Text(span, "id"), field, literal, Style(span));
    }

    private static StyleChangeDto[] Style(Dictionary<string, JsonElement> fields)
    {
        var changes = Items(fields, "style", 23, StyleCommandJson.Change);
        var names = changes.Select(change => change.Property).ToHashSet(StringComparer.Ordinal);
        bool Conflicts(string whole) => names.Contains(whole) && names.Any(name => name.StartsWith(whole + ".", StringComparison.Ordinal));
        if (names.Count != changes.Length || Conflicts("unsung.shadow") || Conflicts("unsung.glow")
            || names.Any(name => name != "opacity" && !name.StartsWith("typography.", StringComparison.Ordinal)
                && !name.StartsWith("unsung.", StringComparison.Ordinal)))
            throw new JsonException("文本块只接受不重复的字形、未唱外观及不透明度。阴影、辉光整项和分量不能同时设置。");
        return changes;
    }

    private static T[] Items<T>(Dictionary<string, JsonElement> fields, string name, int limit, Func<JsonElement, T> read)
    {
        var array = Required(fields, name);
        if (array.ValueKind != JsonValueKind.Array || array.GetArrayLength() > limit)
            throw new JsonException($"{name} 必须为不超过 {limit} 项的数组。");
        return [.. array.EnumerateArray().Select(read)];
    }

    private static bool Boolean(Dictionary<string, JsonElement> fields, string name) => Required(fields, name) switch
    {
        { ValueKind: JsonValueKind.True } => true,
        { ValueKind: JsonValueKind.False } => false,
        _ => throw new JsonException(name + " 必须为布尔值。"),
    };

    private static string Offset(Dictionary<string, JsonElement> fields, string name)
    {
        string text = Text(fields, name);
        return (text[0] == '-' ? text[1..] : text).All(char.IsAsciiDigit)
            && long.TryParse(text, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out long value)
            ? value.ToString(CultureInfo.InvariantCulture) : throw new JsonException(name + " 必须为有符号十进制 Int64 微秒字符串。");
    }
}
