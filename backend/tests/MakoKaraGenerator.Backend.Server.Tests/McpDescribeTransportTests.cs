using System.Text.Json;
using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task DescribeRequiresBindingAndExcludesNonProjectCommands()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f));
        Dictionary<string, object?> args = new() { ["bindingId"] = "wrong" };
        Assert.True((await agent.CallToolAsync("mako_describe", args)).IsError);
        args["bindingId"] = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        var catalog = Data(await agent.CallToolAsync("mako_describe", args));
        Assert.False(catalog.GetProperty("allowEdit").GetBoolean());
        Assert.False(catalog.TryGetProperty("components", out _));
        var names = catalog.GetProperty("commandTypes").EnumerateArray().Select(e => e.GetString()!).ToArray();
        Assert.Contains("styles.patch", names);
        Assert.Contains("presetApplications.patchRecipeOverride", names);
        foreach (var type in new[] { "presetApplications.apply", "presetApplications.update", "project.applyEdits",
                     "styles.Patch", "unknown", "" })
        {
            Assert.DoesNotContain(type, names);
            args["commandType"] = type;
            var result = await agent.CallToolAsync("mako_describe", args);
            Assert.True(result.IsError);
            Assert.Equal("invalidRequest", result.StructuredContent!.Value.GetProperty("code").GetString());
        }
    }

    [Fact]
    public async Task EveryDescribedEditIncludesOnlyItsReachableLocalSchemas()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f, edit: true));
        var binding = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        Dictionary<string, object?> args = new() { ["bindingId"] = binding };
        var catalog = Data(await agent.CallToolAsync("mako_describe", args));
        Assert.True(catalog.GetProperty("allowEdit").GetBoolean());
        var names = catalog.GetProperty("commandTypes").EnumerateArray().Select(e => e.GetString()!).ToArray();
        // Review changes to the frozen edit union for additional out-of-project dependencies.
        Assert.Equal(99, names.Distinct(StringComparer.Ordinal).Count());
        foreach (string type in names)
        {
            args["commandType"] = type;
            var detail = Data(await agent.CallToolAsync("mako_describe", args));
            Assert.Equal(catalog.GetProperty("contractVersion").GetString(), detail.GetProperty("contractVersion").GetString());
            var schema = detail.GetProperty("schema");
            Assert.Equal(type, schema.GetProperty("properties").GetProperty("type").GetProperty("const").GetString());
            var schemas = detail.GetProperty("components").GetProperty("schemas");
            HashSet<string> reachable = new(StringComparer.Ordinal);
            CheckReferences(schema, schemas, reachable);
            Assert.Equal(reachable.Count, schemas.EnumerateObject().Count());
            if (type == "styles.patch") Assert.Contains("PackageStyleMaterialDtoInput", reachable);
        }
    }

    private static void CheckReferences(JsonElement node, JsonElement schemas, HashSet<string> reachable)
    {
        if (node.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in node.EnumerateArray()) CheckReferences(item, schemas, reachable);
            return;
        }
        if (node.ValueKind != JsonValueKind.Object) return;
        if (node.TryGetProperty("$ref", out var reference))
        {
            const string prefix = "#/components/schemas/";
            string path = reference.GetString()!;
            Assert.StartsWith(prefix, path, StringComparison.Ordinal);
            string name = path[prefix.Length..];
            if (reachable.Add(name)) CheckReferences(schemas.GetProperty(name), schemas, reachable);
        }
        if (node.TryGetProperty("properties", out var fields))
        {
            foreach (string field in new[] { "templateLibraryId", "packageAssetId", "assetId", "fileHandle", "projectSessionId" })
                Assert.False(fields.TryGetProperty(field, out _));
            if (fields.TryGetProperty("analysisJobId", out var job)) Assert.Equal("null", job.GetProperty("type").GetString());
        }
        foreach (var property in node.EnumerateObject()) CheckReferences(property.Value, schemas, reachable);
    }
}
