using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Server;

internal sealed record McpRound(string RoundId, string CheckpointId, string StartRevision, string HeadRevision,
    string? ParentRoundId = null, string? SubmittedReviewRevision = null, int UndoSteps = 0, int RedoSteps = 0)
{
    // Each changed delegated command creates one unmerged history entry. The writer checks
    // HeadRevision before committing, so the contiguous suffix cannot contain a GUI edit.
    internal McpRound Advance(string type, string revision) => type switch
    {
        "history.undo" => this with { HeadRevision = revision, UndoSteps = UndoSteps - 1, RedoSteps = RedoSteps + 1 },
        "history.redo" => this with { HeadRevision = revision, UndoSteps = UndoSteps + 1, RedoSteps = RedoSteps - 1 },
        _ => this with { HeadRevision = revision, UndoSteps = Math.Min(UndoSteps + 1, ProjectHistory.DefaultCapacity), RedoSteps = 0 },
    };
}

internal sealed partial class McpGrant
{
    // A transport disconnect must not allow a second write to overtake an accepted operation.
    // Only the writer accesses _operations. Status reads immutable round snapshots.
    private int _writing;
    private int _checkpoints;
    private McpRound? _round;
    private sealed record Operation(string Kind, string? RoundId, RequestMetadataDto Metadata);
    private readonly Dictionary<string, Operation> _operations = new(StringComparer.Ordinal);

    public bool TryEnter() => Interlocked.CompareExchange(ref _writing, 1, 0) == 0;
    public void Exit() => Volatile.Write(ref _writing, 0);
    public int CheckpointCount => Volatile.Read(ref _checkpoints);
    public McpRound? Round
    {
        get => Volatile.Read(ref _round);
        set => Volatile.Write(ref _round, value);
    }

    public void Begin(McpRound round)
    {
        Interlocked.Increment(ref _checkpoints);
        Round = round;
    }

    public BackendErrorResponse? Reserve(string operationId, string kind, string? roundId,
        string host, DateTimeOffset deadline, out RequestMetadataDto? metadata, out bool retry)
    {
        metadata = null;
        retry = false;
        if (string.IsNullOrWhiteSpace(operationId) || operationId.Length > 128)
            return new(BackendErrorCode.InvalidRequest, "operationId 需要 1 至 128 个字符。", "operationId");
        if (_operations.TryGetValue(operationId, out var existing))
        {
            if (existing.Kind != kind || existing.RoundId != roundId)
                return new(BackendErrorCode.RequestIdReuse, "operationId 已用于其他操作或轮次。", "operationId");
            metadata = existing.Metadata;
            retry = true;
            return null;
        }

        // Keep the original deadline even after the native receipt expires. Never turn a late
        // retry into a new edit. Payload matching is performed by ClientRequestReceiptStore.
        if (_operations.Count >= 1024)
            return new(BackendErrorCode.RequestQuotaExceeded, "本次授权的写入次数已达上限，请重新授权。");
        metadata = new(Guid.NewGuid().ToString("N"), host, deadline);
        _operations.Add(operationId, new(kind, roundId, metadata));
        return null;
    }
}
