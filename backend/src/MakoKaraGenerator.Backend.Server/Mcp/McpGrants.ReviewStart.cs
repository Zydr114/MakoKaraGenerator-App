using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class McpGrants
{
    // 独占本次 GUI 送审期间的 Agent 写入名额。授权锁不覆盖副本 I/O。
    internal BackendErrorResponse? ReserveReviewStart(string owner, string project, out McpGrant? writer)
    {
        lock (_gate)
        {
            Prune();
            writer = _grants.Values.FirstOrDefault(g => g.Owner == owner && g.Project == project && g.AllowEdit);
            if (writer is null) return null;
            if (!writer.TryEnter()) return new(BackendErrorCode.SessionConflict, "请等待在途写入完成。");
            if (writer.Round is not null && !writer.Paused)
            {
                writer.Exit();
                return new(BackendErrorCode.SessionConflict, "Agent 正在制作，请先暂停接管。");
            }
            return null;
        }
    }

    internal void ReleaseReviewStart(McpGrant? writer, bool published)
    {
        if (writer is null) return;
        lock (_gate)
        {
            if (published && writer.Round is not null)
            {
                writer.WriteEpoch++;
                writer.Round = null;
            }
            writer.Exit();
        }
    }
}
