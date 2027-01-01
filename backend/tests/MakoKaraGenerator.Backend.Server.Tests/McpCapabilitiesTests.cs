using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task McpCapabilitiesReflectTheActualDeploymentAndLibrarySchemasAreScoped()
    {
        await using var f = await Fixture.Create();
        await using var viewer = await Connect(await Issue(f));
        var bindingId = Field(Data(await viewer.CallToolAsync("mako_attach")), "bindingId");
        const string tool = "mako_capabilities";
        ToolError(await Invoke(viewer, tool, new { bindingId = "invalid" }), "unauthorizedClient");
        var summary = Data(await Invoke(viewer, tool, new { bindingId }));
        Assert.False(summary.GetProperty("allowNetwork").GetBoolean());
        Assert.False(summary.GetProperty("allowSave").GetBoolean());
        Assert.Equal(384 * 1024, summary.GetProperty("upload").GetProperty("maxChunkBytes").GetInt32());
        foreach (var view in new[] { "validation", "analysis", "export" })
        {
            var caps = Data(await Invoke(viewer, tool, new { bindingId, view }));
            Assert.Equal(caps.GetProperty("enabled").GetBoolean(), summary.GetProperty("enabled").GetProperty(view).GetBoolean());
        }
        var devices = Data(await Invoke(viewer, tool, new { bindingId, view = "renderBackends" }));
        Assert.NotEmpty(devices.GetProperty("backends").EnumerateArray());
        ToolError(await Invoke(viewer, "mako_describe", new { bindingId, commandType = "configuration.delete" }), "invalidRequest");
        await using var agent = await Connect(await Issue(f, true, true));
        bindingId = Field(Data(await agent.CallToolAsync("mako_attach")), "bindingId");
        var names = Data(await Invoke(agent, "mako_describe", new { bindingId })).GetProperty("libraryCommandTypes");
        Assert.Equal(10, names.GetArrayLength());
        foreach (var name in names.EnumerateArray())
        {
            var commandType = name.GetString()!;
            var item = Data(await Invoke(agent, "mako_describe", new { bindingId, commandType }));
            var parts = commandType.Split('.');
            Assert.Equal("mako_" + parts[0] + "_write", Field(item, "tool"));
            if (commandType is "template.create" or "template.replace")
                Assert.Equal("full", Field(item.GetProperty("schema").GetProperty("properties").GetProperty("definitionFormat"), "const"));
            Assert.Equal(parts[1], Field(item.GetProperty("schema").GetProperty("properties").GetProperty("type"), "const"));
        }
    }
}
