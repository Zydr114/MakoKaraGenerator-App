using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Reflection;
using System.Text.Json;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed class StyleCommandsTransportTests : PreviewTransportTestBase
{
    [Fact]
    public async Task HTTP默认节点物化与片段覆写遵循真实路径且保留行查询()
    {
        await using var f = await Fixture.Create();
        string path = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}";
        var workspace = (ProjectWorkspace)typeof(ProjectSession).GetProperty("Workspace", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(f.Project)!;
        workspace.Replace(workspace.Project with { LyricPresentation = LyricPresentationDefinition.Empty });
        string nodeId = LyricSceneIds.Regular("primary");
        string lineId = workspace.Project.Lyrics.AllLines.First().Id;
        string nodeQuery = "targetKind=node&nodeId=" + Uri.EscapeDataString(nodeId);
        using var patch = await PostRawEditing(f, "0", $$"""{"type":"styles.patch","targets":[{"kind":"node","nodeId":"{{nodeId}}"}],"changes":[{"property":"opacity","value":0.4}]}""");
        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        Assert.NotNull(workspace.Project.LyricPresentation.FindNode(nodeId)?.StyleOverride);
        var node = await f.Http.GetFromJsonAsync<ProjectStyleResponse>(path + "/style?expectedRevision=1&" + nodeQuery, Json);
        Assert.Single(node!.Local);
        using var create = await PostRawEditing(f, "1", $$"""{"type":"orchestration.createClip","branchId":"primary","clipId":"clip","lineIds":["{{lineId}}"],"containerId":"{{nodeId}}"}""");
        Assert.Equal(HttpStatusCode.OK, create.StatusCode);
        const string clipQuery = "targetKind=clip&branchId=primary&clipId=clip";
        var inherited = await f.Http.GetFromJsonAsync<ProjectResolvedStyleResponse>(path + "/resolved-style?expectedRevision=2&" + clipQuery, Json);
        Assert.Equal(.4f, inherited!.Style.Opacity);
        Assert.Equal($"lyricPresentation.nodes.{nodeId}.styleOverride", inherited.Sources.Single(s => s.Property == "opacity").SourcePath);
        using var clip = await PostRawEditing(f, "2", """{"type":"styles.patch","targets":[{"kind":"clip","branchId":"primary","clipId":"clip"}],"changes":[{"property":"opacity","value":0.6}]}""");
        Assert.Equal(HttpStatusCode.OK, clip.StatusCode);
        var line = await f.Http.GetFromJsonAsync<ProjectResolvedStyleResponse>(path + "/resolved-style?expectedRevision=3&branchId=primary&lineId=" + Uri.EscapeDataString(lineId), Json);
        Assert.Equal(.6f, line!.Style.Opacity);
        using var restore = await PostRawEditing(f, "3", """{"type":"styles.restore","targets":[{"kind":"clip","branchId":"primary","clipId":"clip"}],"properties":["opacity"]}""");
        Assert.Equal(HttpStatusCode.OK, restore.StatusCode);
        var read = await f.Http.GetFromJsonAsync<ProjectStyleResponse>(path + "/style?expectedRevision=4&" + clipQuery, Json);
        Assert.Empty(read!.Local);
        Assert.Equal(.4f, read.StaticHierarchy.Opacity);
        using var mixed = await f.Http.GetAsync(path + "/resolved-style?expectedRevision=4&" + clipQuery + "&lineId=x");
        Assert.Equal(HttpStatusCode.BadRequest, mixed.StatusCode);
    }

    [Fact]
    public async Task HTTP辉光叶值显式关闭和继承可往返()
    {
        await using var f = await Fixture.Create();
        string path = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}";
        var lyrics = (await f.Http.GetFromJsonAsync<ProjectLyricsWindowResponse>(path + "/lyrics/window?branchId=primary&expectedRevision=0", Json))!;
        string target = JsonSerializer.Serialize(new TokenStyleTargetDto("primary", lyrics.Lines[0].Id, lyrics.Lines[0].Tokens[0].Id), Json);
        using var set = await PostRawEditing(f, "0", $$"""{"type":"styles.patch","targets":[{{target}}],"changes":[{"property":"unsung.glow.blurRadiusPx","value":6},{"property":"unsung.glow.spreadPx","value":2}]}""");
        Assert.Equal(HttpStatusCode.OK, set.StatusCode);
        string route = path + "/style?expectedRevision=1&kind=token&branchId=primary&lineId=" + Uri.EscapeDataString(lyrics.Lines[0].Id) + "&tokenId=" + Uri.EscapeDataString(lyrics.Lines[0].Tokens[0].Id);
        using var read = await f.Http.GetAsync(route); Assert.Equal(HttpStatusCode.OK, read.StatusCode);
        using var document = JsonDocument.Parse(await read.Content.ReadAsStringAsync());
        var hierarchy = document.RootElement.GetProperty("staticHierarchy");
        Assert.Equal(6, hierarchy.GetProperty("unsung").GetProperty("glow").GetProperty("blurRadiusPx").GetSingle());
        Assert.Equal("{\"kind\":\"follow\"}", hierarchy.GetProperty("sung").GetProperty("glow").GetRawText());
        using var close = await PostRawEditing(f, "1", $$$"""{"type":"styles.patch","targets":[{{{target}}}],"changes":[{"property":"unsung.glow","value":null},{"property":"sung.glow","value":{"kind":"set","value":null}}]}""");
        Assert.Equal(HttpStatusCode.OK, close.StatusCode);
        using var restore = await PostRawEditing(f, "2", $$"""{"type":"styles.restore","targets":[{{target}}],"properties":["unsung.glow","sung.glow"]}""");
        Assert.Equal(HttpStatusCode.OK, restore.StatusCode);
        using var invalid = await PostRawEditing(f, "3", $$"""{"type":"styles.patch","targets":[{{target}}],"changes":[{"property":"unsung.glow.opacity","value":null}]}""");
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
    }
    [Fact]
    public async Task HTTP注音大小和距离支持数字显式空值及恢复()
    {
        await using var f = await Fixture.Create();
        string path = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}";
        var lyrics = (await f.Http.GetFromJsonAsync<ProjectLyricsWindowResponse>(path + "/lyrics/window?branchId=primary&expectedRevision=0", Json))!;
        var line = lyrics.Lines[0];
        string target = JsonSerializer.Serialize(new TokenStyleTargetDto("primary", line.Id, line.Tokens[0].Id), Json);
        using var patch = await PostRawEditing(f, "0", $$"""{"type":"styles.patch","targets":[{{target}}],"changes":[{"property":"ruby.relativeScale","value":0.6},{"property":"ruby.gapPx","value":null}]}""");
        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        string query = $"/style?expectedRevision=1&kind=token&branchId=primary&lineId={Uri.EscapeDataString(line.Id)}&tokenId={Uri.EscapeDataString(line.Tokens[0].Id)}";
        using var read = await f.Http.GetAsync(path + query);
        Assert.Equal(HttpStatusCode.OK, read.StatusCode);
        using var document = JsonDocument.Parse(await read.Content.ReadAsStringAsync());
        var ruby = document.RootElement.GetProperty("staticHierarchy").GetProperty("ruby");
        Assert.Equal(.6, ruby.GetProperty("relativeScale").GetDouble());
        Assert.Equal(JsonValueKind.Null, ruby.GetProperty("gapPx").ValueKind);
        Assert.Equal(JsonValueKind.Null, document.RootElement.GetProperty("local").EnumerateArray().Single(v => v.GetProperty("property").GetString() == "ruby.gapPx").GetProperty("value").ValueKind);
        using var restore = await PostRawEditing(f, "1", $$"""{"type":"styles.restore","targets":[{{target}}],"properties":["ruby.relativeScale","ruby.gapPx"]}""");
        Assert.Equal(HttpStatusCode.OK, restore.StatusCode);
        using var malformed = await PostRawEditing(f, "2", $$"""{"type":"styles.patch","targets":[{{target}}],"changes":[{"property":"ruby.gapPx","value":"2"}]}""");
        Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
    }

    [Fact]
    public async Task HTTP样式二命令四层实际JSON显式空值和历史刷新保持一致()
    {
        await using var f = await Fixture.Create();
        string path = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}";
        var lyrics = (await f.Http.GetFromJsonAsync<ProjectLyricsWindowResponse>(path + "/lyrics/window?branchId=primary&expectedRevision=0", Json))!;
        var line = lyrics.Lines[0]; string target = JsonSerializer.Serialize(new LineStyleTargetDto("primary", line.Id), Json);
        string command = $$"""{"type":"styles.patch","targets":[{{target}}],"changes":[{"property":"typography.fontFamilyName","value":null},{"property":"unsung.strokes","value":[]},{"property":"unsung.shadow","value":null},{"property":"opacity","value":0.5}]}""";
        using var applied = await PostRawEditing(f, "0", command); Assert.Equal(HttpStatusCode.OK, applied.StatusCode);
        var response = (await applied.Content.ReadFromJsonAsync<ProjectCommandResponse>(Json))!;
        Assert.Equal(1, response.StyleResult!.ChangedTargetCount); Assert.True(response.ChangeSet.RequiresFullRefresh);
        Assert.Equal(["styles", "renderInputs"], response.ChangeSet.Areas); Assert.Equal([line.Id], response.ChangeSet.LineIds);
        string route = path + "/style?expectedRevision=1&kind=line&branchId=primary&lineId=" + Uri.EscapeDataString(line.Id);
        using var read = await f.Http.GetAsync(route); Assert.Equal(HttpStatusCode.OK, read.StatusCode);
        string text = await read.Content.ReadAsStringAsync(); using var document = JsonDocument.Parse(text); var root = document.RootElement;
        Assert.Equal("staticHierarchy", root.GetProperty("resolution").GetString()); Assert.Equal("1", root.GetProperty("protocolVersion").GetString());
        Assert.Equal(JsonValueKind.Null, root.GetProperty("staticHierarchy").GetProperty("typography").GetProperty("fontFamilyName").ValueKind);
        var unsung = root.GetProperty("staticHierarchy").GetProperty("unsung");
        Assert.Equal(0, unsung.GetProperty("strokes").GetArrayLength()); Assert.Equal(JsonValueKind.Null, unsung.GetProperty("shadow").ValueKind);
        foreach (string property in new[] { "typography.fontFamilyName", "unsung.shadow" })
            Assert.Equal(JsonValueKind.Null, root.GetProperty("local").EnumerateArray().Single(v => v.GetProperty("property").GetString() == property).GetProperty("value").ValueKind);
        Assert.Equal(0, root.GetProperty("local").EnumerateArray().Single(v => v.GetProperty("property").GetString() == "unsung.strokes").GetProperty("value").GetArrayLength());
        foreach (string query in new[] { "kind=project", "kind=branch&branchId=primary", "kind=token&branchId=primary&lineId=" + line.Id + "&tokenId=" + line.Tokens[0].Id })
        {
            using var layer = await f.Http.GetAsync(path + "/style?expectedRevision=1&" + query); Assert.Equal(HttpStatusCode.OK, layer.StatusCode);
        }
        using var restored = await PostRawEditing(f, "1", $$"""{"type":"styles.restore","targets":[{{target}}],"properties":["typography.fontFamilyName","unsung.strokes","unsung.shadow","opacity"]}""");
        Assert.Equal(HttpStatusCode.OK, restored.StatusCode); Assert.Equal("styles.restore", (await restored.Content.ReadFromJsonAsync<ProjectCommandResponse>(Json))!.UndoName);
        using var undo = await PostRawEditing(f, "2", "{\"type\":\"history.undo\"}"); Assert.Equal(HttpStatusCode.OK, undo.StatusCode);
        var undone = (await undo.Content.ReadFromJsonAsync<ProjectCommandResponse>(Json))!; Assert.Null(undone.StyleResult); Assert.Equal(["project"], undone.ChangeSet.Areas); Assert.True(undone.ChangeSet.RequiresFullRefresh);
        using var redo = await PostRawEditing(f, "3", "{\"type\":\"history.redo\"}"); Assert.Equal(HttpStatusCode.OK, redo.StatusCode);
        Assert.True((await redo.Content.ReadFromJsonAsync<ProjectCommandResponse>(Json))!.ChangeSet.RequiresFullRefresh);
        var capabilities = (await f.Http.GetFromJsonAsync<BackendCapabilitiesResponse>("/api/v1/capabilities", Json))!;
        foreach (string feature in new[] { "project-sessions.style.read", "project-sessions.commands.styles.patch", "project-sessions.commands.styles.restore" }) Assert.Contains(feature, capabilities.Features);
    }

    [Fact]
    public async Task HTTP全部叶与整表属性完整typedwire保渐变几何且新枚举准确大小写()
    {
        await using var f = await Fixture.Create();
        var line = (await f.Http.GetFromJsonAsync<ProjectLyricsWindowResponse>($"/api/v1/project-sessions/{f.Project.ProjectSessionId}/lyrics/window?branchId=primary&expectedRevision=0", Json))!.Lines[0];
        string target = JsonSerializer.Serialize(new LineStyleTargetDto("primary", line.Id), Json);
        const string material = "{\"kind\":\"gradient\",\"gradient\":{\"kind\":\"linear\",\"angleDegrees\":123,\"centerX\":-3,\"centerY\":4,\"radiusX\":-5,\"radiusY\":-6,\"coordinateSpace\":\"glyph\",\"colorSpace\":\"oklch\",\"huePath\":\"decreasing\",\"stops\":[{\"offset\":0,\"color\":{\"red\":1,\"green\":2,\"blue\":3,\"alpha\":4}},{\"offset\":0,\"color\":{\"red\":5,\"green\":6,\"blue\":7,\"alpha\":8}},{\"offset\":1,\"color\":{\"red\":9,\"green\":10,\"blue\":11,\"alpha\":12}}]}}";
        const string color = "{\"red\":20,\"green\":30,\"blue\":40,\"alpha\":50}";
        string strokes = "[{\"material\":" + material + ",\"widthPx\":3.25,\"join\":\"bevel\"},{\"material\":{\"kind\":\"solid\",\"color\":" + color + "},\"widthPx\":2,\"join\":\"miter\"}]";
        const string shadowGradient = "{\"kind\":\"linear\",\"angleDegrees\":90,\"centerX\":0.5,\"centerY\":0.5,\"radiusX\":0.5,\"radiusY\":0.5,\"coordinateSpace\":\"line\",\"colorSpace\":\"linearRgb\",\"huePath\":\"shorter\",\"stops\":[{\"offset\":0,\"color\":{\"red\":255,\"green\":0,\"blue\":0,\"alpha\":255}},{\"offset\":1,\"color\":{\"red\":0,\"green\":0,\"blue\":255,\"alpha\":255}}]}";
        (string Property, string Value)[] pairs = [
            ("typography.fontFamilyName", "\"   \""), ("typography.fallbackFamilyNames", "[\"A\",\"B\"]"), ("typography.fontSizePx", "88.5"), ("typography.fontWeight", "425"),
            ("typography.isBold", "true"), ("typography.isItalic", "true"), ("typography.letterSpacingPx", "-1.5"), ("unsung.fill", material), ("sung.fill", material),
            ("unsung.strokes", strokes), ("sung.strokes", "{\"kind\":\"set\",\"value\":" + strokes + "}"),
            ("unsung.shadow.color", color), ("unsung.shadow.gradient", shadowGradient), ("unsung.shadow.opacity", "0.75"), ("unsung.shadow.angleDegrees", "321.5"), ("unsung.shadow.distancePx", "4.5"), ("unsung.shadow.blurRadiusPx", "0"), ("unsung.shadow.spreadPx", "2.5"),
            ("sung.shadow.color", color), ("sung.shadow.gradient", "null"), ("sung.shadow.opacity", "0.5"), ("sung.shadow.angleDegrees", "21.5"), ("sung.shadow.distancePx", "1.5"), ("sung.shadow.blurRadiusPx", "2.25"), ("sung.shadow.spreadPx", "1.5"),
            ("unsung.glow.color", color), ("unsung.glow.opacity", "0.25"), ("unsung.glow.blurRadiusPx", "6"), ("unsung.glow.spreadPx", "2"),
            ("sung.glow.color", color), ("sung.glow.opacity", "0.35"), ("sung.glow.blurRadiusPx", "7"), ("sung.glow.spreadPx", "3"),
            ("wipe.featherRatio", "0.2"), ("wipe.highlight.color", color), ("wipe.highlight.widthRatio", "0.25"), ("wipe.highlight.opacity", "0.8"), ("wipe.highlight.blend", "\"screen\""),
            ("verticalCenterRatio", "0.6"), ("horizontalAlignment", "\"right\""), ("opacity", "0.8"), ("scale", "1.25")];
        string changes = string.Join(',', pairs.Select(pair => "{\"property\":\"" + pair.Property + "\",\"value\":" + pair.Value + "}"));
        string command = $$"""{"type":"styles.patch","targets":[{{target}}],"changes":[{{changes}}]}""";
        using var first = await PostRawEditing(f, "0", command); Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        using var second = await PostRawEditing(f, "1", command); Assert.Equal(HttpStatusCode.OK, second.StatusCode); Assert.False((await second.Content.ReadFromJsonAsync<ProjectCommandResponse>(Json))!.Changed);
        using var leaves = await f.Http.GetAsync($"/api/v1/project-sessions/{f.Project.ProjectSessionId}/style?kind=line&branchId=primary&lineId={line.Id}&expectedRevision=1");
        var local = (await leaves.Content.ReadFromJsonAsync<ProjectStyleResponse>(Json))!.Local;
        Assert.Equal(pairs.Select(pair => pair.Property), local.Select(value => value.Property));
        string whole = $$$"""{"type":"styles.patch","targets":[{{{target}}}],"changes":[{"property":"unsung.strokes","value":[{"material":{{{material}}},"widthPx":7,"join":"round"}]},{"property":"unsung.shadow","value":{"color":{"red":1,"green":2,"blue":3,"alpha":4},"gradient":{{{shadowGradient}}},"opacity":0.5,"angleDegrees":45,"distancePx":2,"blurRadiusPx":0,"spreadPx":3.5}}]}""";
        using var full = await PostRawEditing(f, "1", whole); Assert.Equal(HttpStatusCode.OK, full.StatusCode);
        using var read = await f.Http.GetAsync($"/api/v1/project-sessions/{f.Project.ProjectSessionId}/style?kind=line&branchId=primary&lineId={line.Id}&expectedRevision=2");
        Assert.Equal(HttpStatusCode.OK, read.StatusCode); var style = (await read.Content.ReadFromJsonAsync<ProjectStyleResponse>(Json))!;
        var gradient = Assert.IsType<GradientStyleMaterialDto>(style.StaticHierarchy.Unsung.Fill).Gradient;
        Assert.Equal(-5, gradient.RadiusX); Assert.Equal(-3, gradient.CenterX); Assert.Equal(0, gradient.Stops[1].Offset); Assert.Equal(StyleGradientColorSpace.Oklch, gradient.ColorSpace);
        Assert.Equal(425, style.StaticHierarchy.Typography.FontWeight); Assert.Equal("   ", style.StaticHierarchy.Typography.FontFamilyName);
        Assert.DoesNotContain(style.Local, value => value.Property == "unsung.shadow"); Assert.Contains(style.Local, value => value.Property == "unsung.shadow.blurRadiusPx");
        Assert.Equal(3.5f, style.StaticHierarchy.Unsung.Shadow!.SpreadPx);
        Assert.NotNull(style.StaticHierarchy.Unsung.Shadow.Gradient);
        Assert.Equal(7, Assert.Single(style.StaticHierarchy.Unsung.Strokes).WidthPx);
        Assert.Equal(StyleStrokeJoin.Miter, style.StaticHierarchy.Sung.Strokes.Value![1].Join); Assert.Equal(StyleWipeHighlightBlend.Screen, style.StaticHierarchy.Wipe.Highlight!.Blend);
        Assert.Equal(3, style.StaticHierarchy.Sung.Glow.Value!.SpreadPx);
    }

    [Theory]
    [InlineData("")]
    [InlineData("?kind=project")]
    [InlineData("?expectedRevision=0")]
    [InlineData("?expectedRevision=0&kind=Project")]
    [InlineData("?expectedRevision=0&kind=project&branchId=primary")]
    [InlineData("?expectedRevision=0&kind=project&kind=project")]
    [InlineData("?expectedRevision=0&kind=branch")]
    [InlineData("?expectedRevision=0&kind=line&branchId=primary")]
    [InlineData("?expectedRevision=0&kind=token&branchId=primary&lineId=l")]
    [InlineData("?expectedRevision=0&kind=project&unknown=1")]
    [InlineData("?expectedRevision=0&Kind=project")]
    public async Task HTTP样式读取严格唯一查询与目标联合(string query)
    {
        await using var f = await Fixture.Create();
        using var response = await f.Http.GetAsync($"/api/v1/project-sessions/{f.Project.ProjectSessionId}/style" + query);
        await Error(response, HttpStatusCode.BadRequest, BackendErrorCode.InvalidRequest);
    }

    public static IEnumerable<object[]> InvalidStyleChanges()
    {
        string[] values = [
            "{\"property\":\"opacity\"}", "{\"property\":\"opacity\",\"value\":null}", "{\"property\":\"opacity\",\"value\":\"0.5\"}",
            "{\"property\":\"opacity\",\"value\":0.5,\"value\":0.5}", "{\"property\":\"Opacity\",\"value\":0.5}", "{\"property\":\"opacity\",\"value\":0.5,\"x\":1}",
            "{\"property\":\"horizontalAlignment\",\"value\":\"Right\"}", "{\"property\":\"horizontalAlignment\",\"value\":2}",
            "{\"property\":\"unsung.strokes\",\"value\":[{\"material\":{\"kind\":\"solid\",\"color\":{\"red\":0,\"green\":0,\"blue\":0,\"alpha\":255}},\"widthPx\":1,\"join\":\"ROUND\"}]}",
            "{\"property\":\"unsung.strokes\",\"value\":[{\"material\":{\"kind\":\"solid\",\"color\":{\"red\":0,\"green\":0,\"blue\":0,\"alpha\":255}},\"widthPx\":1,\"join\":\"round\",\"position\":\"outside\"}]}",
            "{\"property\":\"unsung.strokes\",\"value\":null}", "{\"property\":\"stroke\",\"value\":null}", "{\"property\":\"unsung.strokes\",\"value\":[" + string.Join(',', Enumerable.Repeat("{\"material\":{\"kind\":\"solid\",\"color\":{\"red\":0,\"green\":0,\"blue\":0,\"alpha\":255}},\"widthPx\":1,\"join\":\"round\"}", 5)) + "]}",
            "{\"property\":\"sung.strokes\",\"value\":{\"kind\":\"set\"}}", "{\"property\":\"sung.shadow\",\"value\":{\"kind\":\"follow\",\"value\":null}}",
            "{\"property\":\"sung.glow\",\"value\":null}", "{\"property\":\"sung.shadow\",\"value\":{\"kind\":\"Follow\"}}", "{\"property\":\"wipe.highlight.blend\",\"value\":\"Screen\"}",
            "{\"property\":\"sung.strokes\",\"value\":{\"kind\":\"set\",\"value\":[{\"material\":{\"kind\":\"package\",\"packageId\":\"p\",\"revision\":\"r\",\"exportId\":\"e\"},\"widthPx\":1,\"join\":\"round\"}]}}",
            "{\"property\":\"unsung.fill\",\"value\":{\"kind\":\"gradient\",\"gradient\":{\"kind\":\"linear\",\"angleDegrees\":0,\"centerX\":0.5,\"centerY\":0.5,\"radiusX\":0.5,\"radiusY\":0.5,\"coordinateSpace\":\"progress\",\"colorSpace\":\"oklch\",\"huePath\":\"shorter\",\"stops\":[{\"offset\":0,\"color\":{\"red\":1,\"green\":2,\"blue\":3,\"alpha\":4}},{\"offset\":1,\"color\":{\"red\":1,\"green\":2,\"blue\":3,\"alpha\":4}}]}}}",
            "{\"property\":\"unsung.shadow.color\",\"value\":{\"red\":0,\"green\":0,\"blue\":0}}", "{\"property\":\"unsung.shadow.color\",\"value\":{\"red\":0,\"green\":0,\"blue\":0,\"alpha\":255,\"extra\":1}}",
            "{\"property\":\"unsung.shadow.color\",\"value\":{\"red\":\"0\",\"green\":0,\"blue\":0,\"alpha\":255}}", "{\"property\":\"unsung.shadow.color\",\"value\":{\"red\":0,\"red\":1,\"green\":0,\"blue\":0,\"alpha\":255}}",
            "{\"property\":\"unsung.fill\",\"value\":null}", "{\"property\":\"unsung.fill\",\"value\":{\"kind\":\"package\",\"packageId\":\"p\",\"revision\":\"r\",\"exportId\":\"e\"}}",
            "{\"property\":\"typography.fallbackFamilyNames\",\"value\":[null]}", "{\"property\":\"typography.isBold\",\"value\":1}", "{\"property\":\"typography.fontWeight\",\"value\":425.5}",
        ];
        return values.Select(v => new object[] { v });
    }
    [Theory]
    [MemberData(nameof(InvalidStyleChanges))]
    public async Task HTTP新样式全部嵌套strict且stale目标不掩盖形状400(string change)
    {
        await using var f = await Fixture.Create();
        using var response = await PostRawEditing(f, "0", $$"""{"type":"styles.patch","targets":[{"kind":"line","branchId":"missing","lineId":"missing"}],"changes":[{{change}}]}""");
        await Error(response, HttpStatusCode.BadRequest, BackendErrorCode.InvalidRequest);
        Assert.Equal("0", (await f.Projects.ReadHistoryAsync(f.Client.ClientId, f.Project.ProjectSessionId))!.ProjectRevision);
    }

    [Theory]
    [InlineData("{\"type\":\"styles.patch\",\"targets\":[{\"kind\":\"project\",\"lineId\":null}],\"changes\":[{\"property\":\"opacity\",\"value\":0.5}]}")]
    [InlineData("{\"type\":\"styles.patch\",\"targets\":[{\"kind\":\"project\"},{\"kind\":\"project\"}],\"changes\":[{\"property\":\"opacity\",\"value\":0.5}]}")]
    [InlineData("{\"type\":\"styles.patch\",\"targets\":[{\"kind\":\"project\"},{\"kind\":\"branch\",\"branchId\":\"primary\"}],\"changes\":[{\"property\":\"opacity\",\"value\":0.5}]}")]
    [InlineData("{\"type\":\"styles.patch\",\"targets\":[{\"kind\":\"project\"}],\"changes\":[{\"property\":\"opacity\",\"value\":0.5},{\"property\":\"opacity\",\"value\":0.5}]}")]
    [InlineData("{\"type\":\"styles.patch\",\"targets\":[{\"kind\":\"project\"}],\"changes\":[{\"property\":\"unsung.glow\",\"value\":null},{\"property\":\"unsung.glow.spreadPx\",\"value\":3}]}")]
    [InlineData("{\"type\":\"styles.restore\",\"targets\":[{\"kind\":\"branch\",\"branchId\":\"primary\"}],\"properties\":[\"sung.shadow\",\"sung.shadow.color\"]}")]
    [InlineData("{\"type\":\"styles.restore\",\"targets\":[{\"kind\":\"branch\",\"branchId\":\"primary\"}],\"properties\":[\"opacity\",\"opacity\"]}")]
    [InlineData("{\"type\":\"styles.patch\",\"targets\":[],\"changes\":[]}")]
    [InlineData("{\"type\":\"styles.restore\",\"targets\":[{\"kind\":\"project\"}],\"properties\":[]}")]
    [InlineData("{\"type\":\"styles.patch\",\"targets\":[{\"kind\":\"project\"}],\"changes\":[{\"property\":\"opacity\",\"value\":0.5}],\"startUs\":null}")]
    public async Task HTTP样式目标重复混种父子冲突和跨type字段400(string command)
    {
        await using var f = await Fixture.Create(); using var response = await PostRawEditing(f, "0", command);
        await Error(response, HttpStatusCode.BadRequest, BackendErrorCode.InvalidRequest);
    }

    [Fact]
    public async Task HTTP样式新值与意图资源门禁413且拒绝无修订历史变化()
    {
        await using var f = await Fixture.Create();
        string largeFont = JsonSerializer.Serialize(new string('f', 257));
        string[] commands = [
            $$"""{"type":"styles.patch","targets":[{"kind":"project"}],"changes":[{"property":"typography.fontFamilyName","value":{{largeFont}}}]}""",
            "{\"type\":\"styles.patch\",\"targets\":[{\"kind\":\"branch\",\"branchId\":\"" + new string('i', 66000) + "\"}],\"changes\":[{\"property\":\"opacity\",\"value\":0.5}]}",
        ];
        foreach (string command in commands) { using var response = await PostRawEditing(f, "0", command); await Error(response, HttpStatusCode.RequestEntityTooLarge, BackendErrorCode.ResourceTooLarge); }
        Assert.Equal(0, (await f.Projects.ReadHistoryAsync(f.Client.ClientId, f.Project.ProjectSessionId))!.UndoCount);
    }

    [Fact]
    public async Task HTTP样式认证归属只读关闭与长精确ID保合法入口()
    {
        await using var f = await Fixture.Create(); string path = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}";
        var workspace = (ProjectWorkspace)typeof(ProjectSession).GetProperty("Workspace", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(f.Project)!;
        string branch = " " + new string('b', 129) + " "; string line = " " + new string('l', 129) + " "; string token = " " + new string('t', 129) + " ";
        var secondary = LyricBranch.Create(branch, "secondary", lines: [LyricLine.Create(line, "字", tokens: [LyricToken.Create(token, "字")])]);
        workspace.Replace(workspace.Project with { Lyrics = workspace.Project.Lyrics with { Branches = [workspace.Project.Lyrics.Branches[0], secondary] } });
        string target = JsonSerializer.Serialize<StyleTargetDto>(new TokenStyleTargetDto(branch, line, token), Json);
        using var patch = await PostRawEditing(f, "0", $$"""{"type":"styles.patch","targets":[{{target}}],"changes":[{"property":"opacity","value":0.5}]}"""); Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        string query = "/style?expectedRevision=1&kind=token&branchId=" + Uri.EscapeDataString(branch) + "&lineId=" + Uri.EscapeDataString(line) + "&tokenId=" + Uri.EscapeDataString(token);
        using var read = await f.Http.GetAsync(path + query); Assert.Equal(HttpStatusCode.OK, read.StatusCode);
        Assert.Equal(new TokenStyleTargetDto(branch, line, token), (await read.Content.ReadFromJsonAsync<ProjectStyleResponse>(Json))!.Target);
        using var missing = await f.Http.GetAsync(path + "/style?expectedRevision=1&kind=branch&branchId=missing"); await Error(missing, HttpStatusCode.NotFound, BackendErrorCode.CommandRejected);
        using var stale = await f.Http.GetAsync(path + "/style?expectedRevision=0&kind=project"); await Error(stale, HttpStatusCode.Conflict, BackendErrorCode.RevisionConflict);
        var other = f.Clients.Register(f._security.BootstrapToken, new()).Response!;
        using var request = new HttpRequestMessage(HttpMethod.Get, path + query); request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", other.AccessToken); request.Headers.Add("X-Mako-Client-Id", other.ClientId);
        using var denied = await f.Http.SendAsync(request); await Error(denied, HttpStatusCode.NotFound, BackendErrorCode.SessionNotFound);
        typeof(ProjectSession).GetProperty("IsReadOnly", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(f.Project, true);
        using var ro = await PostRawEditing(f, "1", "{\"type\":\"styles.patch\",\"targets\":[{\"kind\":\"project\"}],\"changes\":[{\"property\":\"opacity\",\"value\":0.3}]}"); await Error(ro, HttpStatusCode.Forbidden, BackendErrorCode.ReadOnlySession);
        typeof(ProjectSession).GetProperty("IsClosed", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(f.Project, true);
        using var closed = await f.Http.GetAsync(path + query); await Error(closed, HttpStatusCode.NotFound, BackendErrorCode.SessionNotFound);
        f.Http.DefaultRequestHeaders.Authorization = null; using var unauthenticated = await f.Http.GetAsync(path + query); await Error(unauthenticated, HttpStatusCode.Unauthorized, BackendErrorCode.UnauthorizedClient);
    }
    [Fact]
    public async Task HTTP已载入非法样式为有界422而失效目标仍404()
    {
        await using var f = await Fixture.Create();
        var workspace = (ProjectWorkspace)typeof(ProjectSession).GetProperty("Workspace", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(f.Project)!;
        workspace.Replace(workspace.Project with { StyleOverride = (workspace.Project.StyleOverride ?? LyricStyleOverride.Empty) with { FontSizePx = 0 } });
        string path = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}/style?expectedRevision=0&";
        using var invalid = await f.Http.GetAsync(path + "kind=project"); Assert.Equal(HttpStatusCode.UnprocessableEntity, invalid.StatusCode);
        var detail = (await invalid.Content.ReadFromJsonAsync<BackendErrorResponse>(Json))!; Assert.Equal(BackendErrorCode.CommandRejected, detail.Code); Assert.Equal("InvalidValue", detail.FailureCode); Assert.Equal("style", detail.Field);
        using var missing = await f.Http.GetAsync(path + "kind=branch&branchId=missing"); await Error(missing, HttpStatusCode.NotFound, BackendErrorCode.CommandRejected);
        using var patch = await PostRawEditing(f, "0", "{\"type\":\"styles.patch\",\"targets\":[{\"kind\":\"project\"}],\"changes\":[{\"property\":\"opacity\",\"value\":0.4}]}");
        await Error(patch, HttpStatusCode.UnprocessableEntity, BackendErrorCode.CommandRejected);
        Assert.Equal("0", (await f.Projects.ReadHistoryAsync(f.Client.ClientId, f.Project.ProjectSessionId))!.ProjectRevision);
    }

}
