using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    /// <summary>可信组合根启用当前profile个人库，不自动采用桌面目录。</summary>
    public void ConfigureTemplateLibrary() =>
        TemplateLibrary.ConfigureTemplateLibrary();

    /// <summary>固定目录描述；不读取个人磁盘入口。</summary>
    public TemplateLibrariesResponse ReadTemplateLibraries() =>
        TemplateLibrary.ReadTemplateLibraries();

    /// <summary>完整读取并验证目录后投影同一修订的一页摘要，分页不限制底层全库IO。</summary>
    public Task<BackendOperationResult<TemplateListResponse>> ReadTemplatesAsync(string libraryId, string? expectedRevision,
        int offset = 0, int limit = 50, CancellationToken cancellationToken = default) =>
        TemplateLibrary.ReadTemplatesAsync(libraryId, expectedRevision, offset, limit, cancellationToken);

    /// <summary>同一精确修订下读取静态完整定义；高级对象只投影执行可用性，不重建静态定义。</summary>
    public Task<BackendOperationResult<TemplateDetailResponse>> ReadTemplateAsync(string libraryId, string expectedRevision,
        string templateId, CancellationToken cancellationToken = default) =>
        TemplateLibrary.ReadTemplateAsync(libraryId, expectedRevision, templateId, cancellationToken);

    /// <summary>显式full读取可编辑完整定义及只读闭包说明，省略格式保留原静态响应。</summary>
    public Task<BackendOperationResult<TemplateDetailResponse>> ReadTemplateAsync(string libraryId, string expectedRevision,
        string templateId, string? definitionFormat, CancellationToken cancellationToken = default) =>
        TemplateLibrary.ReadTemplateAsync(libraryId, expectedRevision, templateId, definitionFormat, cancellationToken);

    /// <summary>为只读候选试看固定同一库修订及模板内容；高级模板不降级为静态样式。</summary>
    public Task<BackendOperationResult<StyleTemplate>> ReadStaticTemplateForPreviewAsync(
        string libraryId, string expectedLibraryRevision, string templateId, string expectedTemplateRevision,
        CancellationToken cancellationToken = default) =>
        TemplateLibrary.ReadStaticTemplateForPreviewAsync(libraryId, expectedLibraryRevision, templateId, expectedTemplateRevision, cancellationToken);

    /// <summary>将请求内的完整静态草稿转换为一次试样会话使用的不可变模板；不写个人库。</summary>
    public static BackendOperationResult<StyleTemplate> CreateDraftTemplateForPreview(
        string draftRevision, StaticTemplateDefinitionDto definition) =>
        TemplateLibraryCoordinator.CreateDraftTemplateForPreview(draftRevision, definition);

    /// <summary>独立库回执；准入先固定typed意图，修订、存在性和新身份只在执行owner中处理。</summary>
    public Task<BackendOperationResult<TemplateLibraryCommandResponse>> ExecuteTemplateLibraryCommandAsync(string clientId,
        string libraryId, TemplateLibraryCommandRequest request, CancellationToken cancellationToken = default) =>
        TemplateLibrary.ExecuteTemplateLibraryCommandAsync(clientId, libraryId, request, cancellationToken);

    /// <summary>完整试样样式，包括未选材质参数；不读取或修改个人库。</summary>
    public static CanonicalStyleDto ExportFullTemplateStyleForPreview(StyleTemplate template) =>
        TemplateLibraryCoordinator.ExportFullTemplateStyleForPreview(template);

    /// <summary>固定完整草稿闭包并经原模板工厂验证，不写库或工程。</summary>
    public Task<BackendOperationResult<StyleTemplate>> CreateFullDraftTemplateForPreviewAsync(string clientId,
        string draftRevision, FullTemplateDefinitionDto definition, CancellationToken cancellationToken = default) =>
        TemplateLibrary.CreateFullDraftTemplateForPreviewAsync(clientId, draftRevision, definition, cancellationToken);

    /// <summary>固定授权上传内容并完整验证原.mktpl闭包；不执行或编译作者。</summary>
    public Task<BackendOperationResult<TemplateImportPreflightResponse>> PreflightTemplateImportAsync(string clientId,
        string libraryId, TemplateImportPreflightRequest request, CancellationToken cancellationToken = default) =>
        TemplateLibrary.PreflightTemplateImportAsync(clientId, libraryId, request, cancellationToken);

    /// <summary>预检对象只能成功消费一次；回执重放保留一次CAS与同一新身份映射。</summary>
    public Task<BackendOperationResult<TemplateImportResponse>> ImportTemplatesAsync(string clientId, string libraryId,
        TemplateImportRequest request, CancellationToken cancellationToken = default) =>
        TemplateLibrary.ImportTemplatesAsync(clientId, libraryId, request, cancellationToken: cancellationToken);

    /// <summary>从精确库修订捕获完整选中定义，发布原格式固定归档bytes。</summary>
    public Task<BackendOperationResult<TemplateArchiveExportResponse>> ExportTemplatesAsync(string clientId, string libraryId,
        TemplateArchiveExportRequest request, CancellationToken cancellationToken = default) =>
        TemplateLibrary.ExportTemplatesAsync(clientId, libraryId, request, cancellationToken);

    /// <summary>已认证读者拥有固定字节引用，TTL或shutdown清理不截断在途读取。</summary>
    public BackendOperationResult<TemplateArchiveContentLease> AcquireTemplateArchive(string clientId, string exportId) =>
        TemplateLibrary.AcquireTemplateArchive(clientId, exportId);
}
