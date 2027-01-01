using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    private const string ImportTool = "mako_asset_import";

    private static string DefaultInbox(JsonElement status)
    {
        var files = status.GetProperty("localFiles");
        Assert.False(files.GetProperty("workspace").GetBoolean());
        Assert.Contains("relativePath", Field(files, "hint"), StringComparison.Ordinal);
        string inbox = Field(files, "inboxPath");
        Assert.True(Path.IsPathFullyQualified(inbox));
        Assert.StartsWith("makokara-inbox-", Path.GetFileName(inbox), StringComparison.Ordinal);
        Assert.True(Directory.Exists(inbox));
        return inbox;
    }

    [Fact]
    public async Task InboxImportsRealArchiveAndReplaysAfterTheTemporaryCopyIsRemoved()
    {
        await using var f = await Fixture.Create();
        var grant = await Issue(f, edit: true, allowLibrary: true, local: true);
        await using var agent = await Connect(grant);
        var attached = Data(await agent.CallToolAsync("mako_attach"));
        string bindingId = Field(attached, "bindingId"), inbox = DefaultInbox(attached);
        Assert.Equal(inbox, DefaultInbox(Data(await Invoke(agent, "mako_status", new { bindingId }))));
        Assert.Empty(Directory.EnumerateFileSystemEntries(inbox));
        string roundId = Field(Data(await Invoke(agent, "mako_round_begin",
            new { bindingId, expectedRevision = "0", operationId = "start" })), "roundId");

        byte[] bytes = await PackageBytes(f);
        string expectedSha256 = Convert.ToHexStringLower(SHA256.HashData(bytes));
        var request = new { bindingId, roundId, expectedRevision = "0", operationId = "from-disk",
            relativePath = "dist/试样.mkfx", expectedSha256 };
        string dist = Directory.CreateDirectory(Path.Combine(inbox, "dist")).FullName;
        string path = Path.Combine(inbox, request.relativePath);
        await File.WriteAllBytesAsync(path, bytes);
        string packageAssetId;
        try
        {
            ToolError(await Invoke(agent, ImportTool, request with { operationId = "stale", expectedRevision = "1" }), "revisionConflict");
            ToolError(await Invoke(agent, ImportTool, request with { operationId = "other", roundId = "other" }), "sessionConflict");
            ToolError(await Invoke(agent, ImportTool, request with { operationId = "digest", expectedSha256 = new string('0', 64) }), "invalidRequest");

            var saved = Data(await Invoke(agent, ImportTool, request));
            Assert.Equal(expectedSha256, Field(saved, "sha256"));
            Assert.Equal("试样.mkfx", Field(saved, "fileName"));
            Assert.Equal(bytes.Length, saved.GetProperty("size").GetInt64());
            Assert.DoesNotContain(Path.GetFileName(inbox), saved.GetRawText(), StringComparison.Ordinal);
            packageAssetId = Field(saved, "assetId");
            Assert.Equal(bytes, await File.ReadAllBytesAsync(path));
        }
        finally
        {
            File.Delete(path);
            Directory.Delete(dist);
        }

        Assert.Equal(packageAssetId, Field(Data(await Invoke(agent, ImportTool, request)), "assetId"));
        ToolError(await Invoke(agent, ImportTool, request with { relativePath = "other.mkfx" }), "requestIdReuse");
        ToolError(await Invoke(agent, ImportTool, request with { expectedSha256 = new string('1', 64) }), "requestIdReuse");
        var metadata = Data(await Invoke(agent, "mako_mkfx_inspect", new { bindingId, packageAssetId }));
        Assert.True(metadata.GetProperty("structureValid").GetBoolean());
        var chunk = Data(await Invoke(agent, "mako_asset_read", new { bindingId, assetId = packageAssetId }));
        Assert.Equal(bytes, chunk.GetProperty("base64").GetBytesFromBase64());

        using var revoked = await f.Http.DeleteAsync(GrantsPath + "/" + grant.Grant.GrantId);
        revoked.EnsureSuccessStatusCode();
        Assert.False(Directory.Exists(inbox));
    }

    [Fact]
    public async Task InboxMediaRequiresTheSameWriterAndReadOnlyGrantsNeverReceiveThePath()
    {
        await using var f = await Fixture.Create();
        var grant = await Issue(f, edit: true);
        await using var agent = await Connect(grant);
        var (bindingId, roundId) = await StartPackageRound(agent);
        string inbox = DefaultInbox(Data(await Invoke(agent, "mako_status", new { bindingId })));
        var upload = new { bindingId, roundId, expectedRevision = "0", operationId = "media",
            directory = "inbox", relativePath = "intro.wav", kind = "audio" };
        string path = Path.Combine(inbox, upload.relativePath);
        var bytes = new byte[384 * 1024 + 37];
        Random.Shared.NextBytes(bytes);
        await File.WriteAllBytesAsync(path, bytes);
        try
        {
            ToolError(await Invoke(agent, ImportTool, upload with { bindingId = "other" }), "unauthorizedClient");
            ToolError(await Invoke(agent, ImportTool, upload with { operationId = "library", kind = "mkfx", relativePath = "a.mkfx" }),
                "resourceUnauthorized");
            ToolError(await Invoke(agent, ImportTool, upload with { operationId = "workspace", directory = "workspace" }),
                "resourceUnauthorized");
            var saved = Data(await Invoke(agent, ImportTool, upload));
            string assetId = Field(saved, "assetId");
            Assert.Equal("audio/wav", Field(saved, "contentType"));
            Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(bytes)), Field(saved, "sha256"));

            await using var reader = await Connect(await Issue(f));
            var read = Data(await reader.CallToolAsync("mako_attach"));
            string other = Field(read, "bindingId");
            foreach (var status in new[] { read, Data(await Invoke(reader, "mako_status", new { bindingId = other })) })
            {
                Assert.False(status.TryGetProperty("localFiles", out var local) && local.ValueKind != JsonValueKind.Null);
                Assert.DoesNotContain(Path.GetFileName(inbox), status.GetRawText(), StringComparison.Ordinal);
            }
            ToolError(await Invoke(reader, ImportTool, upload with { bindingId = other }), "readOnlySession");
            ToolError(await Invoke(reader, "mako_asset_read", new { bindingId = other, assetId }), "resourceUnauthorized");
            using var paused = await f.Http.PostAsJsonAsync(GrantsPath + "/" + grant.Grant.GrantId + "/pause",
                new McpPauseRequest(true, f.Metadata()));
            paused.EnsureSuccessStatusCode();
            ToolError(await Invoke(agent, ImportTool, upload with { operationId = "paused" }), "readOnlySession");
        }
        finally { File.Delete(path); }
    }

    [Fact]
    public async Task InboxRejectsMixedPayloadsAndEnforcesPathTypeAndUploadLimits()
    {
        await using var f = await Fixture.Create(maxAssetBytes: 128);
        await using var agent = await Connect(await Issue(f, edit: true, allowLibrary: true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        string inbox = DefaultInbox(Data(await Invoke(agent, "mako_status", new { bindingId })));
        var request = new { bindingId, roundId, expectedRevision = "0", operationId = "local",
            relativePath = "song.lrc", kind = "lyrics" };
        string path = Path.Combine(inbox, request.relativePath);
        string malformed = Path.Combine(inbox, "bad.mkfx");
        try
        {
            await File.WriteAllTextAsync(path, "[00:00.00]test");
            await File.WriteAllTextAsync(malformed, "bad archive");
            foreach (var (key, value) in new Dictionary<string, object>
            {
                ["base64"] = "AAAA", ["fileName"] = "song.lrc", ["uploadId"] = "transfer", ["offset"] = 1,
                ["final"] = false, ["expectedSha256"] = "not-a-digest", ["directory"] = "other",
            })
            {
                var mixed = JsonSerializer.Deserialize<Dictionary<string, object?>>(JsonSerializer.Serialize(request, Json))!;
                mixed["operationId"] = "mixed-" + key;
                mixed[key] = value;
                ToolError(await agent.CallToolAsync(ImportTool, mixed), "invalidRequest");
            }
            var missing = await Invoke(agent, ImportTool, request with { operationId = "missing", relativePath = "secret/song.lrc" });
            ToolError(missing, "pathNotAllowed");
            string failure = missing.StructuredContent!.Value.GetRawText();
            Assert.DoesNotContain("secret", failure, StringComparison.Ordinal);
            Assert.DoesNotContain(Path.GetFileName(inbox), failure, StringComparison.Ordinal);
            ToolError(await Invoke(agent, ImportTool, request with { operationId = "bad-package", relativePath = "bad.mkfx", kind = "mkfx" }),
                "invalidRequest");
            ToolError(await Invoke(agent, ImportTool, request with { operationId = "bad-kind", kind = "image" }), "unsupportedMediaType");
            var saved = Data(await Invoke(agent, ImportTool, request));
            foreach (string kind in new[] { "lyrics", "authorResource" })
                ToolError(await Invoke(agent, ImportTool, request with { operationId = "wrong-" + kind,
                    relativePath = "bad.mkfx", kind = kind }), "unsupportedMediaType");
            Assert.Equal("song.lrc", Field(saved, "fileName"));

            await File.WriteAllBytesAsync(path, new byte[129]);
            ToolError(await Invoke(agent, ImportTool, request with { operationId = "host-limit" }), "resourceTooLarge");
            using (var file = new FileStream(path, FileMode.Truncate, FileAccess.Write)) file.SetLength(64 * 1024 * 1024 + 1);
            ToolError(await Invoke(agent, ImportTool, request with { operationId = "upload-limit" }), "resourceTooLarge");
        }
        finally
        {
            File.Delete(path);
            File.Delete(malformed);
        }
    }

    [Fact]
    public async Task ClosingAnInboxNeverDeletesFilesAndTheNextGrantCannotInheritThem()
    {
        await using var f = await Fixture.Create();
        var grant = await Issue(f, edit: true);
        await using var agent = await Connect(grant);
        string inbox = DefaultInbox(Data(await agent.CallToolAsync("mako_attach")));
        string path = Path.Combine(inbox, "note.lrc");
        await File.WriteAllTextAsync(path, "keep");
        try
        {
            using var revoked = await f.Http.DeleteAsync(GrantsPath + "/" + grant.Grant.GrantId);
            revoked.EnsureSuccessStatusCode();
            Assert.Equal("keep", await File.ReadAllTextAsync(path));
            await using var next = await Connect(await Issue(f, edit: true));
            var (bindingId, roundId) = await StartPackageRound(next);
            var status = Data(await Invoke(next, "mako_status", new { bindingId }));
            Assert.NotEqual(inbox, DefaultInbox(status));
            var request = new { bindingId, roundId, expectedRevision = "0", operationId = "rebind",
                relativePath = "note.lrc", kind = "lyrics" };
            ToolError(await Invoke(next, ImportTool, request), "pathNotAllowed");
        }
        finally
        {
            File.Delete(path);
            Directory.Delete(inbox);
        }
    }
}
