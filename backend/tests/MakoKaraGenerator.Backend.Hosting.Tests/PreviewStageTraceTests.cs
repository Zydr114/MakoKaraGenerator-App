using System.Text.Json;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class PreviewStageTraceTests
{
    [Fact]
    public void ProgressIsAvailableBeforeCompletionAndOnlyEmitsBoundedCodes()
    {
        using var writer = new StringWriter();
        var trace = new PreviewStageTrace("measurement", writer);
        Assert.Contains("\"stage\":\"begin\"", writer.ToString());
        trace.Mark("worker", 42);
        trace.Mark("failed", code: "SceneMeasurementDeadlineExceeded");
        trace.Mark("failed", code: "C:\\private\\song.wav\ntext");
        var lines = writer.ToString().Split(Environment.NewLine, StringSplitOptions.RemoveEmptyEntries);
        Assert.Equal(4, lines.Length);
        var events = lines.Select(line => JsonSerializer.Deserialize<JsonElement>(line["PREVIEW_DIAGNOSTIC ".Length..])).ToArray();
        Assert.Single(events.Select(item => item.GetProperty("id").GetInt64()).Distinct());
        Assert.Equal(42, events[1].GetProperty("pid").GetInt32());
        Assert.Equal("SceneMeasurementDeadlineExceeded", events[2].GetProperty("code").GetString());
        Assert.Equal("Unclassified", events[3].GetProperty("code").GetString());
        Assert.DoesNotContain("private", writer.ToString());
        writer.Dispose();
        trace.Mark("ready");
    }
}
