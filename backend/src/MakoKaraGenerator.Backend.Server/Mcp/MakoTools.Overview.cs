using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    private Task<CallToolResult> ReadOverview(McpGrant grant, string revision, int offset, int limit, CancellationToken ct)
    {
        if (offset < 0 || limit is < 1 or > 100)
            return Task.FromResult(Invalid("overview 按非默认逐行变换分页，offset 非负，limit 为 1 至 100。"));
        return Read(projects.ReadMcpOverviewAsync(grant.Owner, grant.Project, revision, offset, limit, ct));
    }
}
