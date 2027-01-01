using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task EmbeddedSkillMatchesToolResourcesAndInstallManifestBeforeAttachment()
    {
        const string root = "mako://skills/makokara/";
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f, local: true));
        Assert.Contains("mako_help", agent.ServerInstructions, StringComparison.Ordinal);
        Assert.Contains("topic=connect", agent.ServerInstructions, StringComparison.Ordinal);
        var resources = (await agent.ListResourcesAsync()).Select(r => r.Uri).ToHashSet(StringComparer.Ordinal);
        var index = Data(await agent.CallToolAsync("mako_help"));
        var topics = index.GetProperty("topics").EnumerateArray()
            .ToDictionary(t => t.GetProperty("topic").GetString()!, t => t.GetProperty("uri").GetString());
        var manifest = Data(await agent.CallToolAsync("mako_help", new Dictionary<string, object?> { ["topic"] = "manifest" }));
        Assert.True(resources.Remove(root + "manifest.json"));
        var json = Assert.IsType<TextResourceContents>(Assert.Single((await agent.ReadResourceAsync(root + "manifest.json")).Contents));
        Assert.Equal("application/json", json.MimeType);
        Assert.True(JsonElement.DeepEquals(manifest, JsonSerializer.Deserialize<JsonElement>(json.Text)));

        var summary = new StringBuilder();
        var files = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var entry in manifest.GetProperty("files").EnumerateArray())
        {
            var topic = entry.GetProperty("topic").GetString()!;
            var path = entry.GetProperty("path").GetString()!;
            Assert.Matches(@"^(SKILL|references/[a-z]+)\.md$", path);
            Assert.Equal(root + path, topics[topic]);
            Assert.Equal(root + path, entry.GetProperty("uri").GetString());
            Assert.True(resources.Remove(root + path));
            var resource = await agent.ReadResourceAsync(root + path);
            var body = Assert.IsType<TextResourceContents>(Assert.Single(resource.Contents));
            Assert.Equal("text/markdown", body.MimeType);
            var help = Data(await agent.CallToolAsync("mako_help", new Dictionary<string, object?> { ["topic"] = topic }));
            Assert.Equal(body.Text, help.GetProperty("text").GetString());
            Assert.Equal(Encoding.UTF8.GetByteCount(body.Text), entry.GetProperty("sizeBytes").GetInt32());
            var digest = SkillHash(body.Text);
            Assert.Equal(digest, entry.GetProperty("sha256").GetString());
            Assert.Equal(digest, help.GetProperty("sha256").GetString());
            files.Add(path, body.Text);
            summary.Append(digest).Append("  ").Append(path).Append('\n');
        }
        Assert.Contains("localFiles.inboxPath", files["references/mkfx.md"], StringComparison.Ordinal);
        Assert.Contains("expectedSha256", files["references/delivery.md"], StringComparison.Ordinal);
        foreach (string term in new[] { "overview", "styleDiagnostics", "resolvedStyle", "shadowed" })
            Assert.Contains(term, files["references/layout.md"], StringComparison.Ordinal);
        Assert.Empty(resources);
        Assert.Equal(topics.Count, files.Count);
        foreach (var path in files.Keys.Where(path => path != "SKILL.md"))
            Assert.Contains("(" + path + ")", files["SKILL.md"], StringComparison.Ordinal);
        Assert.Equal(SkillHash(summary.ToString()), manifest.GetProperty("sha256").GetString());
        Assert.False(Assert.Single((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants).Attached);
        var intro = Data(await agent.CallToolAsync("mako_attach")).GetProperty("skill");
        Assert.Contains("topic=manifest", intro.GetProperty("guide").GetString(), StringComparison.Ordinal);
        Assert.Equal(root + "SKILL.md", intro.GetProperty("uri").GetString());
        Assert.Equal(manifest.GetProperty("version").GetString(), intro.GetProperty("version").GetString());
        Assert.Equal(manifest.GetProperty("version").GetString(), index.GetProperty("version").GetString());
    }

    [Fact]
    public async Task SkillLookupRejectsUnlistedInputsAndOnlyDocumentsAvailableMakoTools()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f));
        foreach (string invalid in new[] { "../SKILL.md", "references/preview.md", "file:///tmp/example", "typo" })
            Assert.True((await agent.CallToolAsync("mako_help", new Dictionary<string, object?> { ["topic"] = invalid })).IsError);
        HashSet<string> documented = new(StringComparer.Ordinal);
        var tools = (await agent.ListToolsAsync()).Select(t => t.Name).ToHashSet(StringComparer.Ordinal);
        var index = Data(await agent.CallToolAsync("mako_help"));
        foreach (var entry in index.GetProperty("topics").EnumerateArray())
        {
            var resource = await agent.ReadResourceAsync(entry.GetProperty("uri").GetString()!);
            string text = Assert.IsType<TextResourceContents>(Assert.Single(resource.Contents)).Text;
            foreach (Match match in SkillToolName().Matches(text))
                documented.Add(match.Value);
        }
        Assert.Equal(tools.Order(StringComparer.Ordinal), documented.Order(StringComparer.Ordinal));
    }

    private static string SkillHash(string text) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));

    [GeneratedRegex(@"\bmako_[a-z_]+\b")]
    private static partial Regex SkillToolName();
}
