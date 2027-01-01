using System.Globalization;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal sealed record ReviewSession(string Id, string Revision, ReviewJournal Journal)
{
    public CollaborationResponse Snapshot() => new(Id, Revision, Journal.Snapshot());
}

internal sealed class McpReviews(ProjectSessionRegistry projects)
{
    // A binding may disappear during a review. Keep the history with the open project, never with the transport.
    private readonly ConditionalWeakTable<ProjectSession, Lazy<Task<ReviewJournal>>> _journals = new();

    public async Task<ReviewSession?> OpenAsync(string owner, string id)
    {
        if (!projects.TryGet(owner, id, out var project)) return null;
        var summary = await projects.ReadSummaryAsync(owner, id).ConfigureAwait(false);
        if (summary is null) return null;
        var journal = await _journals.GetValue(project, _ => new(() => LoadAsync(owner, summary))).Value.ConfigureAwait(false);
        if (!projects.TryGet(owner, id, out var current) || !ReferenceEquals(project, current)) return null;
        if (!summary.IsReadOnly && summary.DisplayPath is { } path) journal.BindPath(PathKey(path));
        return new(id, summary.ProjectRevision, journal);
    }

    private static string PathKey(string path) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(Path.GetFullPath(path))));

    private async Task<ReviewJournal> LoadAsync(string owner, ProjectSessionSummaryResponse summary)
    {
        string root = Path.Combine(projects.McpCollaborationRoot, "reviews");
        string? path = summary.DisplayPath is null || summary.IsReadOnly ? null : PathKey(summary.DisplayPath);
        var journal = new ReviewJournal(root, path);
        // Revision numbers are process-local. Never infer identity from a title or a revision after reopening.
        if (path is not null && journal.HasFile)
        {
            string? fingerprint = await projects.McpProjectFingerprintAsync(owner, summary.ProjectSessionId, summary.ProjectRevision).ConfigureAwait(false);
            if (fingerprint is not null) journal.TryRestore(fingerprint, summary.ProjectRevision);
        }
        return journal;
    }
}

internal sealed partial class ReviewJournal(string root, string? path)
{
    internal sealed record Entry(ReviewRoundDto Round, McpReviewArtifact? Artifact = null);
    private readonly Lock _gate = new();
    private Entry[] _entries = [];
    private string? _path = path;
    private readonly string _temporaryId = Guid.NewGuid().ToString("N");
    private string FilePath => Path.Combine(root, (_path ?? _temporaryId) + ".json");
    internal bool HasFile => File.Exists(FilePath);

    public ReviewRoundDto[] Snapshot()
    {
        lock (_gate) return [.. _entries.Select(e => e.Round)];
    }

    public McpReviewArtifact? Artifact(string id)
    {
        lock (_gate) return _entries.FirstOrDefault(e => e.Artifact?.ArtifactId == id)?.Artifact;
    }

    public ReviewPreviewDto? Preview(string id)
    {
        lock (_gate) return _entries.FirstOrDefault(e => e.Round.Preview?.ArtifactId == id)?.Round.Preview;
    }

    public static long FrameTimeUs(int index, int numerator, int denominator) =>
        checked((long)((Int128)index * 1_000_000 * denominator / numerator));

    public void BindPath(string key)
    {
        lock (_gate)
        {
            if (_path == key) return;
            _path = key;
            if (_entries.Length != 0 && Save(_entries) is not null) _path = null;
        }
    }

    public void TryRestore(string fingerprint, string revision)
    {
        try
        {
            if (new FileInfo(FilePath).Length > MaxBytes) return;
            var data = JsonSerializer.Deserialize<Entry[]>(File.ReadAllBytes(FilePath));
            if (data is not { Length: > 0 } || (data[0]?.Round?.Preview?.SourceSha256 ?? data[0]?.Artifact?.SourceSha256) != fingerprint) return;
            _entries = data;
            _entries[0] = data[0] with { Round = data[0].Round with { AlignedRevision = revision } };
        }
        catch (Exception error) when (error is IOException or JsonException or UnauthorizedAccessException)
        {
            throw new ResourceStoreException(BackendErrorCode.ProjectLoadFailed, "审片记录无法读取。请检查协作目录。");
        }
    }

    private const int MaxBytes = 16 * 1024 * 1024;

    // Call under the journal lock. Swap in memory only after the replacement succeeds.
    private BackendErrorResponse? Save(Entry[] entries)
    {
        string temporary = FilePath + "." + Guid.NewGuid().ToString("N") + ".pending";
        try
        {
            // A late reply may arrive while a later snapshot is being prepared. Persist completed sources only.
            var bytes = JsonSerializer.SerializeToUtf8Bytes(entries.Where(e => e.Artifact is not null || e.Round.Preview is not null).ToArray());
            if (bytes.Length > MaxBytes) return new(BackendErrorCode.ResourceQuotaExceeded, "本工程的审片记录已达容量上限。");
            Directory.CreateDirectory(root);
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(bytes);
                stream.Flush(true);
            }
            File.Move(temporary, FilePath, overwrite: true);
            _entries = entries;
            return null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return new(BackendErrorCode.ProjectLoadFailed, "无法保存审片记录，请检查磁盘空间和权限。");
        }
        finally
        {
            try { File.Delete(temporary); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
    }

    private static string Next(ReviewRoundDto r) =>
        (long.Parse(r.ReviewRevision, CultureInfo.InvariantCulture) + 1).ToString(CultureInfo.InvariantCulture);

    private static bool InvalidNotes(ReviewNoteDto[] notes, int frames)
    {
        if (notes.Length > 100) return true;
        HashSet<string> ids = new(StringComparer.Ordinal);
        foreach (var n in notes)
        {
            if (n is null || string.IsNullOrWhiteSpace(n.AnnotationId) || n.AnnotationId.Length > 96 || !ids.Add(n.AnnotationId)
                || string.IsNullOrWhiteSpace(n.Text) || n.Text.Length > 2000 || n.Intent is not ("change" or "approve")
                || n.Scope is not ("line" or "project" or "region" or "application")
                || n.Scope == "line" && n.LineId is null || n.Scope == "application" && n.ApplicationId is null
                || (n.LineId is null) != (n.BranchId is null) || n.TokenId is not null && n.LineId is null
                || n.RecipeId is not null && n.ApplicationId is null
                || n.Scope == "region" && n.Region is null || n.FrameIndex < 0 || n.FrameIndex >= frames
                || n.EndFrameIndex is int end && (n.FrameIndex is not int start || end <= start || end >= frames)) return true;
            foreach (string? id in new[] { n.LineId, n.BranchId, n.RecipeId, n.ApplicationId, n.NodeId, n.TokenId, n.ClipId })
                if (id is not null && (string.IsNullOrWhiteSpace(id) || id.Length > 256)) return true;
            if (n.Region is { } r && (n.FrameIndex is null || !(r.X >= 0 && r.Y >= 0 && r.Width > 0 && r.Height > 0 &&
                r.X + r.Width <= 1 && r.Y + r.Height <= 1))) return true;
        }
        return false;
    }

    public BackendOperationResult<string> Decide(ReviewChangeRequest input, string revision)
    {
        lock (_gate)
        {
            if (_manualStart) return Reject(BackendErrorCode.SessionConflict, "正在准备新审片，请稍后核对。");
            if (string.IsNullOrWhiteSpace(input.RoundId) || string.IsNullOrWhiteSpace(input.ExpectedReviewRevision)
                || input.Action is not ("draft" or "submit" or "approve" or "align" or "reopen")
                || (input.Action == "draft") != (input.Notes is not null)
                || input.Feedback is { Length: > 4000 } || input.Action != "draft" && input.Feedback is not null
                || (input.Action is "align" or "reopen") != (input.ExpectedRevision is not null))
                return Reject(BackendErrorCode.InvalidRequest, "请检查审片动作与字段。");
            // An unsuccessful attempt has no durable source. A human may still align the latest submitted review
            // after taking over the project, then retry with the new feedback revision.
            var rounds = input.Action == "align" ? _entries.SkipWhile(e => e.Round.State == "failed").ToArray() : _entries;
            if (rounds.FirstOrDefault() is not { } head || head.Round.RoundId != input.RoundId)
                return Reject(BackendErrorCode.SessionConflict, "只能处理最新一轮。");
            var current = head.Round;
            if (current.ReviewRevision != input.ExpectedReviewRevision || input.ExpectedRevision is { } expected && expected != revision)
                return Reject(BackendErrorCode.RevisionConflict, "工程或审片版本已改变，请刷新后核对。");
            if ((current.Preview?.FrameCount ?? current.Film?.FrameCount) is not int frames || current.State != (input.Action switch { "align" => "submitted", "reopen" => "approved", _ => "pending" }))
                return Reject(BackendErrorCode.SessionConflict, "此轮当前状态不允许该操作。");
            if (input.Notes is { } notes && InvalidNotes(notes, frames))
                return Reject(BackendErrorCode.InvalidRequest, "请检查意见、对象、帧号和归一化区域。");
            if (input.Action == "submit" && current.Notes.Length == 0 && string.IsNullOrWhiteSpace(current.Feedback))
                return Reject(BackendErrorCode.InvalidRequest, "提交前请先保存意见。");
            var updated = input.Action switch
            {
                "draft" => current with { Notes = input.Notes!, Feedback = input.Feedback },
                "submit" => current with { State = "submitted" },
                "approve" => current with { State = "approved" },
                _ => current with { State = "submitted", AlignedRevision = revision },
            };
            updated = updated with { ReviewRevision = Next(current) };
            var error = Save([head with { Round = updated }, .. rounds.Skip(1)]);
            return error is null ? BackendOperationResult<string>.Success(updated.ReviewRevision) : BackendOperationResult<string>.Rejected(error);
        }

        static BackendOperationResult<string> Reject(BackendErrorCode code, string message) =>
            BackendOperationResult<string>.Rejected(new(code, message));
    }
}
