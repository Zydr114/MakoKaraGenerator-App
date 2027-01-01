using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    public const string AuthorValidationProfile = AuthorWorkflowCoordinator.AuthorValidationProfile;

    internal void StopAuthorWorkflows() => AuthorWorkflows.StopAccepting();

    /// <summary>配置作者草稿根和离线编译参考集；只由可信组合根调用一次。</summary>
    public void ConfigureAuthorWorkflows(string? referenceDirectory, IScriptCompilationService? compilationService = null) =>
        AuthorWorkflows.ConfigureAuthorWorkflows(referenceDirectory, compilationService);

    /// <summary>读取当前客户端拥有的作者草稿。</summary>
    public Task<BackendOperationResult<AuthorDraftResponse>> ReadAuthorDraftAsync(string clientId, string draftId,
        CancellationToken cancellationToken = default) =>
        AuthorWorkflows.ReadAuthorDraftAsync(clientId, draftId, cancellationToken);

    /// <summary>读取当前客户端拥有的全部可恢复作者草稿摘要。</summary>
    public Task<BackendOperationResult<AuthorDraftListResponse>> ReadAuthorDraftsAsync(string clientId,
        CancellationToken cancellationToken = default) =>
        AuthorWorkflows.ReadAuthorDraftsAsync(clientId, cancellationToken);

    /// <summary>读取精确草稿修订下的固定 C# 文件集合；旧修订只要闭包仍保留即可读取。</summary>
    public Task<BackendOperationResult<AuthorDraftSourcesResponse>> ReadAuthorSourcesAsync(string clientId, string draftId,
        string expectedDraftRevision, string sourceRevision, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.ReadAuthorSourcesAsync(clientId, draftId, expectedDraftRevision, sourceRevision, cancellationToken);

    /// <summary>按精确草稿修订保存配置；只更新作者草稿，不写配置库或工程。</summary>
    public Task<BackendOperationResult<AuthorDraftResponse>> SaveAuthorConfigurationAsync(string clientId,
        string draftId, AuthorDraftConfigurationRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.SaveAuthorConfigurationAsync(clientId, draftId, request, cancellationToken);

    /// <summary>读取最近一次编译的完整诊断；诊断与固定源码修订一起持久化。</summary>
    public BackendOperationResult<AuthorCompilationResponse> ReadAuthorCompilation(string clientId, string draftId) =>
        AuthorWorkflows.ReadAuthorCompilation(clientId, draftId);

    /// <summary>从当前客户端授权的固定包资源建立作者草稿。</summary>
    public Task<BackendOperationResult<AuthorDraftResponse>> CreateAuthorDraftAsync(string clientId,
        AuthorDraftCreateRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.CreateAuthorDraftAsync(clientId, request, cancellationToken);

    /// <summary>以精确草稿修订提交完整 C# 源码集合并固定新的包修订。</summary>
    public Task<BackendOperationResult<AuthorSourceRevisionResponse>> SaveAuthorSourceRevisionAsync(string clientId,
        string draftId, AuthorSourceRevisionRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.SaveAuthorSourceRevisionAsync(clientId, draftId, request, cancellationToken);

    /// <summary>独立编译指定保留源码修订，省略时编译最新修订，并持久化最近结果摘要。</summary>
    public Task<BackendOperationResult<AuthorCompilationResponse>> CompileAuthorDraftAsync(string clientId,
        string draftId, AuthorCompilationRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.CompileAuthorDraftAsync(clientId, draftId, request, cancellationToken);

    /// <summary>异步编译固定作者源码；任务输入不随草稿后续修订改变。</summary>
    public Task<BackendOperationResult<JobResponse>> StartAuthorCompilationAsync(string clientId, string draftId,
        AuthorCompilationRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.StartAuthorCompilationAsync(clientId, draftId, request, cancellationToken);

    public BackendOperationResult<AuthorCompilationResponse> ReadAuthorCompilationResult(string clientId, string jobId, bool recovered = false) =>
        AuthorWorkflows.ReadAuthorCompilationResult(clientId, jobId, recovered);

    /// <summary>显式将已有包修订绑定到当前作者配置；SDK2 C# 来源要求成功编译，不改个人库。</summary>
    public Task<BackendOperationResult<AuthorAdoptSourceRevisionResponse>> AdoptAuthorSourceRevisionAsync(string clientId,
        string draftId, AuthorAdoptSourceRevisionRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.AdoptAuthorSourceRevisionAsync(clientId, draftId, request, cancellationToken);

    /// <summary>显式删除作者草稿，释放固定包存储和客户端回收保护。</summary>
    public Task<BackendOperationResult<AuthorDraftDeleteResponse>> DeleteAuthorDraftAsync(string clientId,
        string draftId, AuthorDraftDeleteRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.DeleteAuthorDraftAsync(clientId, draftId, request, cancellationToken);

    /// <summary>持久作者草稿保护客户端身份；显式删除后释放保护。</summary>
    public bool HasAuthorDraft(string clientId) =>
        AuthorWorkflows.HasAuthorDraft(clientId);

    /// <summary>在所有权和精确草稿修订锁内读取保留源码历史；游标必须仍然保留。</summary>
    public Task<BackendOperationResult<AuthorSourceRevisionsResponse>> ReadAuthorSourceRevisionsAsync(
        string clientId, string draftId, string expectedDraftRevision, string? afterSourceRevision = null,
        int? limit = null, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.ReadAuthorSourceRevisionsAsync(clientId, draftId, expectedDraftRevision, afterSourceRevision, limit, cancellationToken);

    /// <summary>只检查当前owner草稿保留的精确源码声明，不创建可分发reference或执行作者。</summary>
    public Task<BackendOperationResult<AuthorSourceInspectionResponse>> InspectAuthorSourceAsync(string clientId,
        string draftId, string expectedDraftRevision, string sourceRevision, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.InspectAuthorSourceAsync(clientId, draftId, expectedDraftRevision, sourceRevision, cancellationToken);

    /// <summary>读取精确草稿修订下完整包清单和全部文件描述；非文本原字节不经此接口返回。</summary>
    public Task<BackendOperationResult<AuthorPackageFilesResponse>> ReadAuthorPackageFilesAsync(string clientId, string draftId,
        string expectedDraftRevision, string sourceRevision, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.ReadAuthorPackageFilesAsync(clientId, draftId, expectedDraftRevision, sourceRevision, cancellationToken);

    /// <summary>
    /// 原子保存完整清单与受支持的源码和资源描述文本，检查结构与配置后才发布新修订。
    /// 不可编辑文件取自 baseSourceRevision（省略时为最新修订）；replacedFiles 列出的图片或字体整份换成新字节，
    /// 清单里仍写基准修订的 sha256，由服务重算。
    /// </summary>
    public Task<BackendOperationResult<AuthorDraftResponse>> SaveAuthorPackageFilesAsync(string clientId, string draftId,
        AuthorPackageFilesRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.SaveAuthorPackageFilesAsync(clientId, draftId, request, cancellationToken);

    /// <summary>
    /// 只读检查：草稿保留修订里的一个图片或字体换成本客户端上传的资源时，原文件和新文件的格式、尺寸或家族名，
    /// 以及给作者的提醒。与保存走同一套校验；不改变草稿。
    /// </summary>
    public Task<BackendOperationResult<AuthorPackageFileReplacementInspectionResponse>> InspectAuthorPackageFileReplacementAsync(
        string clientId, string draftId, AuthorPackageFileReplacementInspectionRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.InspectAuthorPackageFileReplacementAsync(clientId, draftId, request, cancellationToken);

    public Task<BackendOperationResult<AuthorPreviewCapture>> CaptureAuthorPreviewAsync(
        string clientId, PreviewSourceDto source, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.CaptureAuthorPreviewAsync(clientId, source, cancellationToken);

    /// <summary>按可信组合根已解析的设备选择，在作者输入准备前核验 SDK 后端要求。</summary>
    public Task<BackendOperationResult<AuthorPreviewCapture>> CaptureAuthorPreviewAsync(
        string clientId, PreviewSourceDto source, string? renderBackend, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.CaptureAuthorPreviewAsync(clientId, source, renderBackend, cancellationToken);

    /// <summary>
    /// 同上，并按预览的 alpha 模式固定媒体输入：透明预览不读背景，媒体依赖固定为透明无媒体输入；
    /// 不透明预览经宿主分析试样背景，最多等待试样上限后退回分析中输入。
    /// </summary>
    public Task<BackendOperationResult<AuthorPreviewCapture>> CaptureAuthorPreviewAsync(string clientId, PreviewSourceDto source,
        string? renderBackend, bool transparentOutput, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.CaptureAuthorPreviewAsync(clientId, source, renderBackend, transparentOutput, cancellationToken);

    /// <summary>发现本机 profile 中的作者草稿及当前所有权状态。</summary>
    public BackendOperationResult<ProfileAuthorDraftListResponse> ReadProfileAuthorDrafts(string clientId, int limit = 100, string? afterDraftId = null) =>
        AuthorWorkflows.ReadProfileAuthorDrafts(clientId, limit, afterDraftId);

    /// <summary>使用内容和所有权修订原子认领可恢复的作者草稿。</summary>
    public Task<BackendOperationResult<AuthorDraftClaimResponse>> ClaimProfileAuthorDraftAsync(string clientId, string draftId,
        AuthorDraftClaimRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.ClaimProfileAuthorDraftAsync(clientId, draftId, request, cancellationToken);

    public Task<BackendOperationResult<JobResponse>> StartAuthorValidationAsync(string clientId, string draftId,
        AuthorValidationJobRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.StartAuthorValidationAsync(clientId, draftId, request, null, cancellationToken);

    public async Task<BackendOperationResult<JobResponse>> StartMcpAuthorValidationAsync(string clientId, string projectId,
        string expectedRevision, string draftId, AuthorValidationJobRequest request, Func<bool> canWrite)
    {
        if (!TryGet(clientId, projectId, out var session))
            return BackendOperationResult<JobResponse>.Rejected(MissingSessionError(projectId));
        using McpLibraryWriter writer = new(this, clientId, projectId, session, expectedRevision, canWrite);
        return await AuthorWorkflows.StartAuthorValidationAsync(clientId, draftId, request, writer.AcquireAsync,
            CancellationToken.None).ConfigureAwait(false);
    }

    public void ConfigureScriptConfigurations() =>
        AuthorWorkflows.ConfigureScriptConfigurations();

    public BackendOperationResult<ScriptConfigurationListResponse> ReadScriptConfigurations(string? expectedRevision = null) =>
        AuthorWorkflows.ReadScriptConfigurations(expectedRevision);

    public BackendOperationResult<ScriptConfigurationDetailResponse> ReadScriptConfiguration(string id, string expectedRevision) =>
        AuthorWorkflows.ReadScriptConfiguration(id, expectedRevision);

    public Task<BackendOperationResult<ScriptConfigurationCommandResponse>> ExecuteScriptConfigurationCommandAsync(
        string clientId, ScriptConfigurationCommandRequest request, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.ExecuteScriptConfigurationCommandAsync(clientId, request, cancellationToken);

    /// <summary>固定当前所有者精确草稿修订中的完整包；读取名额保持到内容租约关闭。</summary>
    public Task<BackendOperationResult<EffectPackageDownloadLease>> OpenAuthorPackageAsync(string clientId,
        string draftId, string expectedDraftRevision, string sourceRevision, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.OpenAuthorPackageAsync(clientId, draftId, expectedDraftRevision, sourceRevision, cancellationToken);

    /// <summary>固定精确个人配置库修订中组件原有的完整包，不改变导出或参数。</summary>
    public Task<BackendOperationResult<EffectPackageDownloadLease>> OpenScriptConfigurationPackageAsync(
        string configurationId, string expectedRevision, CancellationToken cancellationToken = default) =>
        AuthorWorkflows.OpenScriptConfigurationPackageAsync(configurationId, expectedRevision, cancellationToken);
}
