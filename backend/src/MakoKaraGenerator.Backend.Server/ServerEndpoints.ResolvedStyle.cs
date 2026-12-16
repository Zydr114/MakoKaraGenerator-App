using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal static partial class ServerEndpoints
{
    private static async Task<IResult> GetResolvedStyleAsync(string id, HttpRequest request, ProjectSessionRegistry registry)
    {
        string[] required = ["expectedRevision"];
        string[] allowed = [.. required, "branchId", "lineId", "targetKind", "tokenId", "clipId", "nodeId"];
        if (required.Any(key => request.Query[key].Count != 1) || request.Query.Any(field =>
            !allowed.Contains(field.Key, StringComparer.Ordinal) || field.Value.Count != 1))
            return Error(new(BackendErrorCode.InvalidRequest, "resolved-style 需要唯一 expectedRevision 和有效目标。", "query"));
        return Result(await registry.ReadResolvedStyleAsync(Client(request), id, request.Query["expectedRevision"][0],
            request.Query["branchId"].FirstOrDefault(), request.Query["lineId"].FirstOrDefault(), request.Query["tokenId"].FirstOrDefault(),
            request.Query["clipId"].FirstOrDefault(), request.Query["nodeId"].FirstOrDefault(), request.Query["targetKind"].FirstOrDefault(),
            request.HttpContext.RequestAborted));
    }
}
