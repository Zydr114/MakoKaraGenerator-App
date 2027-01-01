using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal static partial class ServerEndpoints
{
    // 调用者已核对当前 GUI 身份、工程及登记此制品的轮次。禁止用路由中的 ID 拼接路径。
    private static async Task ReadReviewMediaAsync(HttpContext context, ProjectSessionRegistry projects, McpReviewArtifact artifact)
    {
        var acquired = await projects.AcquireMcpReviewReadAsync(artifact, context.RequestAborted);
        if (acquired.Error is { } error)
        {
            await WriteError(context, error, StatusCode(error.Code));
            return;
        }
        using var lease = acquired.Response!;
        context.Response.Headers.CacheControl = "private, no-store";
        context.Response.Headers.ContentDisposition = "inline";
        await ReadImmutableContentAsync(context.Request, context.Response, lease.Stream, artifact.SizeBytes, artifact.ContentType, artifact.Sha256);
    }
}
