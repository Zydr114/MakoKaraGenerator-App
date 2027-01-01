using System.ComponentModel;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    private sealed record ModelInfo(MdxModelDto Model, bool Available, long SizeBytes, bool Downloadable);

    private static ModelInfo PublicModel(AudioModelStore store, AudioModelStateDto state) =>
        new(state.Model with { DownloadUrl = null }, state.Available, state.SizeBytes, store.IsBundledDownload(state.Model.Id));

    [McpServerTool(Name = "mako_audio_models", ReadOnly = true, OpenWorld = false)]
    [Description("列出音轨分离模型及本地可用性。downloadable 为内置目录支持下载，不代表已获网络授权。")]
    public CallToolResult AudioModels(string bindingId)
    {
        if (!grants.Bound(Grant, bindingId)) return Unbound();
        var store = accessor.HttpContext!.RequestServices.GetService<AudioModelStore>();
        if (store is null) return Failure(new(BackendErrorCode.TaskUnavailable, "当前部署未配置音频模型库。"));
        return Output(new { models = store.Read().Models.Select(item => PublicModel(store, item)) });
    }

    [McpServerTool(Name = "mako_audio_model_write", Destructive = false, Idempotent = true, OpenWorld = true)]
    [Description("管理跨工程共用的音轨分离模型，需要库权限。register 传 model 参数与 SHA-256，不接受下载地址。import 传 modelId 和本次授权上传的 audioModel 素材 assetId。download 仅传内置目录 modelId，另需网络授权。")]
    public Task<CallToolResult> AudioModelWrite(string bindingId, string roundId, string expectedRevision,
        string operationId, string action, CancellationToken cancellationToken, MdxModelDto? model = null,
        string? modelId = null, string? assetId = null)
    {
        if (action switch
        {
            "register" => model is not { DownloadUrl: null } || modelId is not null || assetId is not null,
            "import" => model is not null || string.IsNullOrWhiteSpace(modelId) || string.IsNullOrWhiteSpace(assetId),
            "download" => model is not null || string.IsNullOrWhiteSpace(modelId) || assetId is not null,
            _ => true,
        }) return Task.FromResult(Invalid("请核对 action 和模型参数，不接受下载地址或本机路径。"));

        return LibraryWrite<ModelInfo>(bindingId, roundId, expectedRevision, operationId, "mako_audio_model_write",
            new { action, model, modelId, assetId }, async (grant, canWrite) =>
            {
                var services = accessor.HttpContext!.RequestServices;
                var store = services.GetService<AudioModelStore>();
                if (store is null) return BackendOperationResult<ModelInfo>.Rejected(new(BackendErrorCode.TaskUnavailable, "当前部署未配置音频模型库。"));
                if (action == "download" && (!grant.AllowNetwork || !store.IsBundledDownload(modelId!)))
                    return BackendOperationResult<ModelInfo>.Rejected(new(BackendErrorCode.ResourceUnauthorized, "下载需要网络授权且只能选择内置模型。"));
                if (action == "import" && !grant.OwnsAsset(assetId, "audioModel"))
                    return BackendOperationResult<ModelInfo>.Rejected(new(BackendErrorCode.ResourceUnauthorized, "请先在本授权上传 audioModel 素材。"));

                // The native model store verifies the stream and checks the grant immediately
                // before publishing. A network timeout must not pin a writer beyond its retry window.
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(
                    services.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping);
                deadline.CancelAfter(TimeSpan.FromSeconds(projects.MaxCommandRetryWindowSeconds));
                try
                {
                    AudioModelStateDto state;
                    if (action == "register") state = store.Register(model!, canWrite);
                    else if (action == "download")
                        state = await store.DownloadAsync(modelId!, deadline.Token, canWrite).ConfigureAwait(false);
                    else
                    {
                        using var asset = services.GetRequiredService<ResourceStore>().AcquireRead(grant.Owner, assetId!);
                        if (asset.Asset.Sha256 != store.Get(modelId!).Sha256)
                            return BackendOperationResult<ModelInfo>.Rejected(new(BackendErrorCode.InvalidRequest, "模型 SHA-256 与已注册声明不一致。"));
                        state = await store.ImportAsync(modelId!, asset.Stream, deadline.Token, canWrite).ConfigureAwait(false);
                    }
                    return BackendOperationResult<ModelInfo>.Success(PublicModel(store, state));
                }
                catch (ResourceStoreException error)
                { return BackendOperationResult<ModelInfo>.Rejected(new(error.Code, error.Message, error.Field)); }
                catch (ArgumentException error)
                { return BackendOperationResult<ModelInfo>.Rejected(new(BackendErrorCode.InvalidRequest, error.Message, "model")); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException or HttpRequestException or OperationCanceledException)
                { return BackendOperationResult<ModelInfo>.Rejected(new(BackendErrorCode.TaskExecutionFailed, "模型准备失败，请核对网络、存储和文件校验。")); }
            }, cancellationToken);
    }
}
