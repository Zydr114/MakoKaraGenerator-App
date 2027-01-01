using System.ComponentModel;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    [McpServerTool(Name = "mako_capabilities", ReadOnly = true, OpenWorld = false)]
    [Description("按需查询当前部署。summary 列授权、版本、上传与任务限制。renderBackends 读取可用设备，analysis、export、validation 查看各任务能力。设备支持不代替实际输出验证。")]
    public Task<CallToolResult> Capabilities(string bindingId, CancellationToken cancellationToken, string view = "summary")
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Task.FromResult(Unbound());
        var services = accessor.HttpContext!.RequestServices;
        if (view == "renderBackends")
            return Read(services.GetRequiredService<PreviewBackendService>().ReadRenderBackendsAsync(grant.Owner, cancellationToken));
        if (view != "summary")
            return Task.FromResult(view switch
            {
                "analysis" => Output(projects.AnalysisCapabilities),
                "validation" => Output(projects.ValidationCapabilities),
                "export" => Output(projects.ExportCapabilities),
                _ => Invalid("未知的部署能力视图。"),
            });

        var store = services.GetRequiredService<ResourceStore>();
        return Task.FromResult(Output(new
        {
            Edits.Value.ContractVersion,
            protocolVersion = BackendProtocol.Version,
            productVersion = typeof(ServerEndpoints).Assembly.GetName().Version?.ToString(3),
            grant.AllowEdit, grant.AllowLibrary, grant.AllowNetwork, grant.AllowSave, grant.Paused,
            grant.AllowImportDirectory, localFiles = grant.LocalFiles(),
            projects.MaxCommandRetryWindowSeconds, projects.Receipts.MaxReceiptsPerClient,
            upload = new
            {
                maxChunkBytes = MaxChunkBytes, maxBytes = MaxUploadBytes,
                maxAudioModelBytes = UploadBudget("audioModel"), store.MaxAssetBytes, store.MaxAssetQuotaBytes,
                store.UnreferencedAssetLifetimeSeconds, store.MaxAssets, mimeTypes = ResourceStore.AllowedMimeTypes,
            },
            enabled = new
            {
                analysis = projects.AnalysisCapabilities.Enabled, export = projects.ExportCapabilities.Enabled,
                validation = projects.ValidationCapabilities.Enabled,
            },
        }));
    }
}
