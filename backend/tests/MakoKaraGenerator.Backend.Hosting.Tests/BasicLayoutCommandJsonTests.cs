using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class BasicLayoutCommandJsonTests
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    [Theory]
    [InlineData(true, null)]
    [InlineData(true, true)]
    [InlineData(true, false)]
    [InlineData(false, null)]
    [InlineData(false, true)]
    [InlineData(false, false)]
    public void 快速布局保留开关三态且旧请求不写空值(bool preview, bool? smartAlignment)
    {
        BasicLayoutCommandDto command = new("primary", "KaraokeDouble", null, "双行", ["上", "下"], "选中", "保留",
            preview, smartAlignment);
        var json = JsonSerializer.SerializeToElement<ProjectCommandDto>(command, Json);
        Assert.Equal(smartAlignment.HasValue, json.TryGetProperty("smartAlignment", out var value));
        if (smartAlignment.HasValue) Assert.Equal(smartAlignment.Value, value.GetBoolean());
        var result = Assert.IsType<BasicLayoutCommandDto>(json.Deserialize<ProjectCommandDto>(Json));
        Assert.Equal(preview, result.Preview);
        Assert.Equal(smartAlignment, result.SmartAlignment);
    }

    [Theory]
    [InlineData("null")]
    [InlineData("0")]
    [InlineData("\"false\"")]
    public void 快速布局显式开关必须是布尔值(string value)
    {
        string json = $$"""
            {"type":"orchestration.previewBasicLayout","branchId":"primary","preset":"KaraokeDouble",
             "layoutName":"双行","slotNames":["上","下"],"selectedSegmentName":"选中","retainedSegmentName":"保留",
             "smartAlignment":{{value}}}
            """;
        Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<ProjectCommandDto>(json, Json));
    }
}
