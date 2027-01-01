using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed partial class BackendProjectPersistenceTests
{
    [Fact]
    public async Task 未保存工程的轮前恢复点在丢弃和重启后仍能独立恢复()
    {
        using Fixture f = await Fixture.CreateAsync();
        Assert.True((await f.EditAsync("0", "100000", "900000")).Accepted);
        ProjectSessionSummaryResponse? before = await f.Registry.ReadSummaryAsync("client", f.SessionId);
        var result = await f.Registry.CreateMcpCheckpointAsync("client", f.SessionId, "1");
        Assert.Null(result.Error);
        Assert.StartsWith("recovery-mcp-", result.Response);
        Assert.Equal(before, await f.Registry.ReadSummaryAsync("client", f.SessionId));
        Assert.Empty(f.Registry.ReadRecentProjects("client").Entries);
        RecoveryCandidateResponse candidate = Assert.Single(f.Registry.ReadRecoveryCandidates("client"));
        Assert.Equal(result.Response, candidate.RecoveryId);
        Assert.Equal("[MCP R1] saved", candidate.ProjectName);
        Assert.False(candidate.HasOriginalPath);

        Assert.True((await f.EditAsync("1", "200000", "1000000")).Accepted);
        JobResponse close = await f.WaitAsync((await f.Registry.StartCloseAsync("client", f.SessionId,
            new("2", "discard", Metadata: f.Meta()))).Response!);
        Assert.Equal("succeeded", close.State);
        await f.Registry.ShutdownAsync();
        Directory.Delete(f.UploadRoot, recursive: true);
        f.Restart();
        Assert.Equal(candidate, Assert.Single(f.Registry.ReadRecoveryCandidates("client")));

        JobResponse recovered = await f.WaitAsync((await f.Registry.StartRecoverAsync("client",
            new(candidate.RecoveryId, f.Meta()))).Response!);
        Assert.Equal("succeeded", recovered.State);
        Assert.True(recovered.IsDirty);
        Assert.False(recovered.Result!.HasPath);
        Assert.True(f.Registry.TryGet("client", recovered.ProjectSessionId!, out ProjectSession session));
        Assert.Equal(100000, session.Workspace.Project.Lyrics.Lines[0].Time!.Value.StartUs);
        Assert.Equal(Fixture.AudioBytes, await File.ReadAllBytesAsync(session.Workspace.Project.AudioPath!));
        Assert.Equal(candidate, Assert.Single(f.Registry.ReadRecoveryCandidates("client")));
        Assert.Empty(f.Registry.ReadRecentProjects("client").Entries);
    }

    [Fact]
    public async Task 恢复点检查所有者修订和只读权限且不改保存基线或最近工程()
    {
        using Fixture f = await Fixture.CreateAsync();
        string handle = await f.HandleAsync("saved.mkgproj");
        await f.WaitAsync((await f.Registry.StartSaveAsync("client", f.SessionId, new("0", handle, f.Meta()))).Response!);
        JobResponse readOnly = await f.WaitAsync((await f.Registry.StartOpenAsync("client", new(handle, "read", f.Meta()))).Response!);
        Assert.Equal(BackendErrorCode.SessionNotFound, (await f.Registry.CreateMcpCheckpointAsync("other", f.SessionId, "0")).Error!.Code);
        Assert.Equal(BackendErrorCode.InvalidRequest, (await f.Registry.CreateMcpCheckpointAsync("client", f.SessionId, "../")).Error!.Code);
        Assert.Equal(BackendErrorCode.RevisionConflict, (await f.Registry.CreateMcpCheckpointAsync("client", f.SessionId, "1")).Error!.Code);
        Assert.Equal(BackendErrorCode.ReadOnlySession, (await f.Registry.CreateMcpCheckpointAsync("client", readOnly.ProjectSessionId!, "0")).Error!.Code);
        Assert.Empty(f.Registry.ReadRecoveryCandidates("client"));

        var recent = Assert.Single(f.Registry.ReadRecentProjects("client").Entries);
        var before = await f.Registry.ReadSummaryAsync("client", f.SessionId);
        Assert.Null((await f.Registry.CreateMcpCheckpointAsync("client", f.SessionId, "0")).Error);
        Assert.Equal(before, await f.Registry.ReadSummaryAsync("client", f.SessionId));
        Assert.Equal(recent, Assert.Single(f.Registry.ReadRecentProjects("client").Entries));

        Assert.True((await f.EditAsync("0", "100000", "900000")).Accepted);
        await f.Registry.ShutdownAsync();
        f.Restart();
        var entries = f.Registry.ReadRecoveryCandidates("client");
        Assert.Equal(2, entries.Length);
        Assert.Single(entries, entry => entry.HasOriginalPath && entry.ProjectName == "saved");
        Assert.Single(entries, entry => !entry.HasOriginalPath && entry.ProjectName == "[MCP R0] saved");
    }

    [Fact]
    public async Task 准备恢复点时允许编辑且冲突和取消不会发布或留下暂存()
    {
        using Fixture f = await Fixture.CreateAsync();
        string root = Path.Combine(f.State, "collaboration", "checkpoints");
        f.Registry.McpCheckpointPreparedForTests = async token =>
        {
            Assert.Empty(f.Registry.ReadRecoveryCandidates("client"));
            Assert.True((await f.EditAsync("0", "100000", "900000").WaitAsync(TimeSpan.FromSeconds(5), token)).Accepted);
        };
        var result = await f.Registry.CreateMcpCheckpointAsync("client", f.SessionId, "0");
        Assert.Equal(BackendErrorCode.RevisionConflict, result.Error!.Code);
        Assert.Empty(Directory.GetDirectories(root));

        using CancellationTokenSource stop = new();
        f.Registry.McpCheckpointPreparedForTests = _ => stop.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => f.Registry.CreateMcpCheckpointAsync("client", f.SessionId, "1", stop.Token));
        Assert.Empty(Directory.GetDirectories(root));
        f.Registry.McpCheckpointPreparedForTests = null;
        Assert.Null((await f.Registry.CreateMcpCheckpointAsync("client", f.SessionId, "1")).Error);
        Assert.Single(f.Registry.ReadRecoveryCandidates("client"));
    }

    [Fact]
    public async Task 媒体丢失时不发布恢复点且重启只清理本服务的孤立暂存()
    {
        using Fixture f = await Fixture.CreateAsync();
        File.Delete(f.Session.Workspace.Project.AudioPath!);
        var result = await f.Registry.CreateMcpCheckpointAsync("client", f.SessionId, "0");
        Assert.Equal(BackendErrorCode.ProjectLoadFailed, result.Error!.Code);
        Assert.Empty(f.Registry.ReadRecoveryCandidates("client"));
        await f.Registry.ShutdownAsync();
        string root = Path.Combine(f.State, "collaboration", "checkpoints");
        string pending = Directory.CreateDirectory(Path.Combine(root, ".pending-" + Guid.NewGuid().ToString("N"))).FullName;
        string other = Directory.CreateDirectory(Path.Combine(root, ".pending-other")).FullName;
        f.Restart();
        Assert.False(Directory.Exists(pending));
        Assert.True(Directory.Exists(other));
    }
}
