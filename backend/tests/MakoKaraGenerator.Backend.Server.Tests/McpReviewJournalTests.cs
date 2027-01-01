using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed class McpReviewJournalTests
{
    private const string Owner = "owner";
    private const string First = "round-one";
    private const string Second = "round-two";
    private const string Feedback = "保留当前版式";
    private static readonly ReviewNoteDto Note = new("note-1", "文字遮挡", "change", "region", 8, new(.15, .2, .5, .25));
    private static readonly ReviewReplyDto Reply = new(Note.AnnotationId, "已调整位置", "第 8 帧");

    [Fact]
    public void LegacyFilmJournalStillRestoresAndAcceptsFrameNotes()
    {
        using TemporaryDirectory files = new();
        string key = new('b', 64);
        var film = new McpReviewArtifact("film-" + Guid.NewGuid().ToString("N"), "1", "opaqueWebmVp9", "video/webm",
            320, 180, 30, 1, 30, 1_000_000, 4096, new string('f', 64), false, new string('a', 64), "validation", "export");
        var dto = new ReviewFilmDto(film.ArtifactId, film.ContentType, 320, 180, 30, 1, 30, "1000000", "4096", film.Sha256, false);
        var round = new { RoundId = First, ProjectRevision = "1", ReviewRevision = "1", State = "pending", Summary = "旧审片",
            CreatedAtUtc = DateTimeOffset.UtcNow, Notes = Array.Empty<ReviewNoteDto>(), Replies = Array.Empty<ReviewReplyDto>(), Film = dto };
        File.WriteAllBytes(files.FilePath(key + ".json"), JsonSerializer.SerializeToUtf8Bytes(new[] { new { Round = round, Artifact = film } }));
        var journal = new ReviewJournal(files.Path, key);
        journal.TryRestore(film.SourceSha256, "0");
        Assert.Equal(film, journal.Artifact(film.ArtifactId));
        Assert.True(journal.Decide(new(First, "1", "draft", Metadata(), [Note], Feedback), "0").Accepted);
        Submit(journal, "0");
        Assert.Equal(Note, Assert.Single(journal.ForAgent()!.Notes));
    }

    [Fact]
    public void FrameTimesUseExactFractionalRateBoundaries()
    {
        Assert.Equal(33_366L, ReviewJournal.FrameTimeUs(1, 30_000, 1_001));
        Assert.Equal(1_001_000L, ReviewJournal.FrameTimeUs(30, 30_000, 1_001));
    }

    [Fact]
    public async Task RestartRestoresPrivateDraftAndLaterSubmittedReviewOnlyForMatchingProject()
    {
        using TemporaryDirectory files = new();
        string path = files.FilePath("song.mkgproj");
        ReviewPreviewDto preview = await SaveFirstDraft(files, path);
        string submitted;
        await using (var host = CreateHost(files))
        {
            var session = await OpenReview(host, path);
            var journal = session.Journal;
            var draft = Assert.Single(session.Snapshot().Rounds);
            Assert.Equal("pending", draft.State);
            Assert.Equal("1", draft.ProjectRevision);
            Assert.Equal("0", session.Revision);
            Assert.False(ReviewJournal.NeedsReconcile(draft, session.Revision));
            Assert.Equal(preview, journal.Preview(preview.ArtifactId));
            Assert.Equal(Note, Assert.Single(draft.Notes));
            Assert.Equal(Feedback, draft.Feedback);
            var hidden = Assert.IsType<ReviewRoundDto>(journal.ForAgent());
            Assert.Empty(hidden.Notes);
            Assert.Null(hidden.Feedback);
            Assert.Equal("0", hidden.ReviewRevision);
            Assert.Equal(BackendErrorCode.SessionConflict, journal.CheckBegin(First, draft.ReviewRevision, session.Revision)!.Code);
            submitted = Submit(journal, session.Revision);
            Assert.True(journal.Reply(First, submitted, Reply).Accepted);
        }
        await using var restarted = CreateHost(files);
        var restored = await OpenReview(restarted, path);
        var published = Assert.IsType<ReviewRoundDto>(restored.Journal.ForAgent(First));
        Assert.Equal("submitted", published.State);
        Assert.Equal(submitted, published.ReviewRevision);
        Assert.Equal(Note, Assert.Single(published.Notes));
        Assert.Equal(Feedback, published.Feedback);
        Assert.Equal(Reply, Assert.Single(published.Replies));
        Assert.Null(restored.Journal.CheckBegin(First, submitted, restored.Revision));
        Assert.Equal(BackendErrorCode.RevisionConflict, restored.Journal.CheckBegin(First, "0", restored.Revision)!.Code);
        Assert.Equal(preview, restored.Journal.Preview(preview.ArtifactId));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task NeitherMatchingContentAtAnotherPathNorChangedContentAtSamePathRestoresReview(bool anotherPath)
    {
        using TemporaryDirectory files = new();
        string path = files.FilePath("song.mkgproj");
        var preview = await SaveFirstDraft(files, path);
        var project = ProjectStore.Load(path).Project!;
        string target = anotherPath ? files.FilePath("copy.mkgproj") : path;
        ProjectStore.Save(anotherPath ? project : project with { Composition = Canvas(640) }, target);

        await using (var host = CreateHost(files))
        {
            var review = await OpenReview(host, target);
            string? actual = await host.McpProjectFingerprintAsync(Owner, review.Id, review.Revision);
            Assert.NotNull(actual);
            Assert.Equal(anotherPath, actual == preview.SourceSha256);
            Assert.Empty(review.Journal.Snapshot());
            Assert.Null(review.Journal.ForAgent(First));
            Assert.Null(review.Journal.Preview(preview.ArtifactId));
        }

        // 拒绝认领不应删除或覆盖原来的记录。
        if (!anotherPath) ProjectStore.Save(project, path);
        await using var original = CreateHost(files);
        Assert.Equal(Note, Assert.Single(Assert.Single((await OpenReview(original, path)).Journal.Snapshot()).Notes));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void ReplyDuringLaterAttemptPersistsOnlyCompletedSnapshots(bool failed)
    {
        using TemporaryDirectory files = new();
        string key = new('b', 64);
        var journal = new ReviewJournal(files.Path, key);
        var preview = WriteDraft(journal, new string('a', 64));
        string submitted = Submit(journal, "1");
        var (grant, round) = StartSecond(journal, submitted);
        if (failed) Assert.False(journal.Finish(grant, round, null, "送审失败"));
        Assert.True(journal.Reply(First, submitted, Reply).Accepted);
        Assert.Equal(failed ? "failed" : "rendering", journal.Snapshot()[0].State);

        var reopened = new ReviewJournal(files.Path, key);
        reopened.TryRestore(preview.SourceSha256, "0");
        var restored = Assert.Single(reopened.Snapshot());
        Assert.Equal(First, restored.RoundId);
        Assert.Equal(Reply, Assert.Single(restored.Replies));
        Assert.Equal(preview, reopened.Preview(preview.ArtifactId));
        Assert.Null(reopened.CheckBegin(First, submitted, "0"));
    }

    [Fact]
    public void AlignSubmittedParentOnlyAfterNewerCaptureFailed()
    {
        using TemporaryDirectory files = new();
        var journal = new ReviewJournal(files.Path, new string('b', 64));
        WriteDraft(journal, new string('a', 64));
        string submitted = Submit(journal, "1");
        var (grant, round) = StartSecond(journal, submitted);
        var align = new ReviewChangeRequest(First, submitted, "align", Metadata(), ExpectedRevision: "3");
        Assert.False(journal.Decide(align, "3").Accepted);
        Assert.Equal("rendering", journal.Snapshot()[0].State);
        Assert.False(journal.Finish(grant, round, null, "送审失败"));
        Assert.Equal("failed", journal.Snapshot()[0].State);
        Assert.Equal(BackendErrorCode.RevisionConflict, journal.CheckBegin(First, submitted, "3")!.Code);
        var decision = journal.Decide(align with { Metadata = Metadata() }, "3");
        Assert.True(decision.Accepted, decision.Error?.Message);
        var restored = Assert.Single(journal.Snapshot());
        Assert.Equal(First, restored.RoundId);
        Assert.Equal("submitted", restored.State);
        Assert.Equal("3", restored.AlignedRevision);
        Assert.NotEqual(submitted, restored.ReviewRevision);
        Assert.Equal(decision.Response, restored.ReviewRevision);
        Assert.Null(journal.CheckBegin(First, restored.ReviewRevision, "3"));
    }

    private static (McpGrant Grant, McpRound Round) StartSecond(ReviewJournal journal, string submitted)
    {
        McpRound round = new(Second, "checkpoint-2", "1", "2", First, submitted);
        var grant = Grant(round);
        Assert.True(journal.Start(grant, round, "第二轮", null, DateTimeOffset.UtcNow, () => true).Accepted);
        return (grant, round);
    }

    private static ReviewPreviewDto WriteDraft(ReviewJournal journal, string fingerprint)
    {
        McpRound round = new(First, "checkpoint-1", "0", "1");
        var grant = Grant(round);
        Assert.True(journal.Start(grant, round, "第一轮", "验证通过", DateTimeOffset.UtcNow, () => true).Accepted);
        ReviewPreviewDto preview = new("preview-" + Guid.NewGuid().ToString("N"),
            320, 180, 30, 1, 30, "1000000", fingerprint, false);
        Assert.True(journal.Finish(grant, round, preview, null));
        var pending = Assert.Single(journal.Snapshot());
        Assert.True(journal.Decide(new(First, pending.ReviewRevision, "draft", Metadata(), [Note], Feedback), "1").Accepted);
        return preview;
    }

    private static string Submit(ReviewJournal journal, string revision)
    {
        var draft = Assert.Single(journal.Snapshot());
        var result = journal.Decide(new(First, draft.ReviewRevision, "submit", Metadata()), revision);
        Assert.True(result.Accepted, result.Error?.Message);
        return result.Response!;
    }

    private static McpGrant Grant(McpRound round) =>
        new(Owner, 1, new("grant", "session", true, true, DateTimeOffset.UtcNow.AddMinutes(5), 1)) { Round = round };

    private static Composition Canvas(int width) => Composition.Create(width, 180, FrameRate.Fps30, new(0, 0, 0, 255), 1_000_000);

    private static async Task<ReviewPreviewDto> SaveFirstDraft(TemporaryDirectory files, string path)
    {
        ProjectStore.Save(Project.Create("初始", Canvas(320)), path);
        await using var host = CreateHost(files);
        var first = await OpenReview(host, path);
        var meta = Metadata(host.HostInstanceId);
        var rename = await host.ExecuteCommandAsync(Owner, first.Id,
            new(first.Revision, new RenameProjectCommandDto("同名工程"), meta.RequestId, meta.HostInstanceId, meta.ValidUntilUtc));
        Assert.True(rename.Accepted, rename.Error?.Message);
        await WaitForJob(host, await host.StartSaveAsync(Owner, first.Id, new("1", Metadata: Metadata(host.HostInstanceId))));
        string? fingerprint = await host.McpProjectFingerprintAsync(Owner, first.Id, "1");
        Assert.NotNull(fingerprint);
        return WriteDraft(first.Journal, fingerprint);
    }

    private static ProjectSessionRegistry CreateHost(TemporaryDirectory files)
    {
        ProjectSessionRegistry host = new(Guid.NewGuid().ToString("N"), new(new() { ResourceRoot = files.FilePath("uploads") }),
            new((_, _) => Task.FromResult<LoadedWaveform?>(null)));
        host.ConfigurePersistence(new() { StateRoot = files.FilePath("state") });
        return host;
    }

    private static async Task<ReviewSession> OpenReview(ProjectSessionRegistry host, string path)
    {
        var grant = host.CreateDesktopProjectGrant(Owner, path, "readWrite");
        Assert.True(grant.Accepted, grant.Error?.Message);
        var job = await WaitForJob(host, await host.StartOpenAsync(Owner,
            new(grant.Response!.HandleId, Metadata: Metadata(host.HostInstanceId))));
        return Assert.IsType<ReviewSession>(await new McpReviews(host).OpenAsync(Owner, job.ProjectSessionId!));
    }

    private static RequestMetadataDto Metadata(string host = "host") =>
        new(Guid.NewGuid().ToString("N"), host, DateTimeOffset.UtcNow.AddMinutes(1));

    private static async Task<JobResponse> WaitForJob(ProjectSessionRegistry host, BackendOperationResult<JobResponse> accepted)
    {
        Assert.True(accepted.Accepted, accepted.Error?.Message);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        while (true)
        {
            var job = host.ReadJob(Owner, accepted.Response!.JobId).Response!;
            if (job.State is "succeeded" or "failed" or "cancelled")
            {
                Assert.True(job.State == "succeeded", job.Error?.Message);
                return job;
            }
            await Task.Delay(10, deadline.Token);
        }
    }
}
