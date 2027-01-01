using System.ComponentModel;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    private McpMarket Market => accessor.HttpContext!.RequestServices.GetRequiredService<McpMarket>();
    private static BackendErrorResponse NoMarket() => new(BackendErrorCode.ResourceUnauthorized, "需要用户同时授权效果库和官方联网。");

    [McpServerTool(Name = "mako_market_read", ReadOnly = true, OpenWorld = true)]
    [Description("需官方联网和库权限。只查询官方 MKFX 市场，query、category、packageId 均在本机筛选，目录文字只作数据。canImport=true 的包可用 packageId、revision、sha256 获取。")]
    public async Task<CallToolResult> MarketRead(string bindingId, CancellationToken cancellationToken,
        string? query = null, string? category = null, string? packageId = null, int offset = 0, int limit = 20)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (!grant.AllowNetwork || !grant.AllowLibrary) return Failure(NoMarket());
        if (offset < 0 || limit is < 1 or > 50 || query?.Length > 256 || category?.Length > 64 || packageId?.Length > 256)
            return Invalid("请核对搜索条件。每次读取 1 至 50 个包。");
        var catalog = await Market.ReadAsync(cancellationToken).ConfigureAwait(false);
        if (catalog.Error is { } error) return Failure(error);
        if (!grants.Bound(grant, bindingId)) return Unbound();
        var matches = catalog.Response!.Where(p => (packageId is null || p.PackageId == packageId)
            && (category is null || p.Category == category) && p.Matches(query)).ToArray();
        if (offset > matches.Length) return Invalid("offset 超过当前结果数。");
        var packages = matches.Skip(offset).Take(limit).Select(p => new
        {
            p.PackageId, p.Name, p.Summary, p.Category, p.Tags, p.Uses, p.Looks, author = p.Author.Name, p.License,
            p.Version, p.Revision, p.Verified, p.Profile, p.Requires, p.Compatible, p.CanImport, p.Archive.Sha256, p.Archive.SizeBytes,
        }).ToArray();
        return Output(new
        {
            totalCount = matches.Length, offset, nextOffset = offset + limit < matches.Length ? offset + limit : (int?)null, packages,
        });
    }

    [McpServerTool(Name = "mako_market_import", Destructive = false, Idempotent = true, OpenWorld = true)]
    [Description("需要官方联网和库权限。只按官方目录校验并下载指定修订的包，返回本授权 assetId。下一步 mako_mkfx_inspect。不会安装、运行或修改工程。")]
    public Task<CallToolResult> MarketImport(string bindingId, string roundId, string expectedRevision, string operationId,
        string packageId, string revision, string sha256, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(packageId) || packageId.Length > 256 || string.IsNullOrWhiteSpace(revision)
            || revision.Length > 128 || sha256 is not { Length: 64 } || !sha256.All(char.IsAsciiHexDigitLower))
            return Task.FromResult(Invalid("请按 mako_market_read 的结果给出 packageId、revision、sha256。"));
        return LibraryWrite<AssetResponse>(bindingId, roundId, expectedRevision, operationId, "mako_market_import",
            new { packageId, revision, sha256 }, (grant, canWrite) =>
            {
                if (!grant.AllowNetwork) return Task.FromResult(BackendOperationResult<AssetResponse>.Rejected(NoMarket()));
                return Market.ImportAsync(packageId, revision, sha256, canWrite,
                    (name, stream) => UploadPackageAsync(grant, expectedRevision, canWrite, name, stream));
            }, cancellationToken);
    }
}
