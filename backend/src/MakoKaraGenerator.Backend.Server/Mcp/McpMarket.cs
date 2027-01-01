using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Backend.Server;

/// <summary>Only the official, fixed market. No request accepts a URL or forwards client headers.</summary>
internal sealed class McpMarket : IDisposable
{
    private const string Origin = "https://mkfx.talium.site";
    private const int CatalogLimit = 4 * 1024 * 1024;
    private const int PackageLimit = 64 * 1024 * 1024;
    private static readonly JsonSerializerOptions CatalogJson = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase, AllowDuplicateProperties = false,
        RespectNullableAnnotations = true, RespectRequiredConstructorParameters = true, MaxDepth = 32,
    };
    private readonly HttpClient _client;
    private readonly SemaphoreSlim _slots = new(2, 2);

    internal McpMarket(HttpMessageHandler? handler = null)
    {
        _client = new(handler ?? new SocketsHttpHandler
        {
            AllowAutoRedirect = false, UseCookies = false, ActivityHeadersPropagator = null,
            ConnectTimeout = TimeSpan.FromSeconds(10), PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            AutomaticDecompression = DecompressionMethods.All,
        });
        _client.DefaultRequestHeaders.UserAgent.ParseAdd("MakoKaraGenerator-MarketDownloader/1.0");
    }

    public void Dispose()
    {
        _client.Dispose();
        _slots.Dispose();
    }

    private sealed record Catalog(int SchemaVersion, string MarketId, Package[] Packages);
    internal sealed record Archive(string FileName, string Url, string Sha256, int SizeBytes);
    internal sealed record Author(string Name);
    internal sealed record Package(string PackageId, string Slug, string Name, string Version, string Revision, string Summary,
        string Category, string License, Author Author, bool Verified, int PackageVersion, string SdkVersion, string ShaderProfile,
        string[] Requires, string[] Tags, Archive Archive, string[]? Uses = null, string[]? Looks = null)
    {
        public EffectPackageProfile Profile => new(PackageVersion, SdkVersion, ShaderProfile);
        public bool Compatible => EffectPackageProfiles.IsSupported(Profile) && Requires.All(EffectPackageProfiles.SupportedV2Capabilities.Contains);

        // The official static site always publishes the archive under files/<slug>/<slug>.mkfx.
        // Older builds advertised a GitHub Pages origin. Never follow it or any catalog-provided URL.
        public string ArchivePath => $"/files/{Slug}/{Slug}.mkfx";
        public bool CanImport => Verified && Compatible && Archive.SizeBytes is > 0 and <= PackageLimit
            && Slug is { Length: > 0 and <= 128 } && Slug.All(c => char.IsAsciiLetterOrDigit(c) || c == '-')
            && Archive.FileName == Slug + ".mkfx"
            && (Archive.Url == Origin + ArchivePath || Archive.Url == "https://zydr114.github.io" + ArchivePath)
            && Archive.Sha256.Length == 64 && Archive.Sha256.All(char.IsAsciiHexDigitLower);

        private static bool Bounded(string[]? values) =>
            values is null || values.Length <= 128 && values.All(s => s is { Length: <= 128 });
        public bool ValidSummary => PackageId is { Length: > 0 and <= 256 } && Name.Length <= 256 && Summary.Length <= 4096
            && Author.Name.Length <= 256 && License.Length <= 256 && Version.Length <= 128 && Revision.Length <= 128
            && SdkVersion.Length <= 64 && ShaderProfile.Length <= 128 && Category.Length <= 64
            && Archive.Sha256.Length <= 128 && Bounded(Requires) && Bounded(Tags) && Bounded(Uses) && Bounded(Looks);

        public bool Matches(string? query)
        {
            if (string.IsNullOrWhiteSpace(query)) return true;
            bool Has(string text) => text.Contains(query, StringComparison.OrdinalIgnoreCase);
            return Has(Name) || Has(PackageId) || Has(Slug) || Has(Author.Name) || Has(Summary) || Tags.Any(Has)
                || Uses?.Any(Has) == true || Looks?.Any(Has) == true;
        }
    }

    internal Task<BackendOperationResult<Package[]>> ReadAsync(CancellationToken token) =>
        ExecuteAsync(async ct => BackendOperationResult<Package[]>.Success(await CatalogAsync(ct).ConfigureAwait(false)), token);

    internal Task<BackendOperationResult<AssetResponse>> ImportAsync(string packageId, string revision, string sha256,
        Func<bool> canWrite, Func<string, Stream, Task<BackendOperationResult<AssetResponse>>> publish) =>
        ExecuteAsync(async ct =>
        {
            var catalog = await CatalogAsync(ct).ConfigureAwait(false);
            var entry = Array.Find(catalog, p => p.PackageId == packageId);
            if (entry is null || entry.Revision != revision || entry.Archive.Sha256 != sha256)
                return BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.RevisionConflict, "请重新查询官方目录并核对包标识、修订和归档摘要。"));
            if (!entry.CanImport)
                return BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.CommandRejected, "该包未验证、来源或尺寸不受支持，或与当前 SDK 不兼容。"));
            if (!canWrite())
                return BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.ReadOnlySession, "用户已暂停或撤销写入。"));
            using var archive = await DownloadAsync(entry.ArchivePath, entry.Archive.SizeBytes, ct).ConfigureAwait(false);
            if (archive.Length != entry.Archive.SizeBytes ||
                Convert.ToHexStringLower(SHA256.HashData(archive.GetBuffer().AsSpan(0, (int)archive.Length))) != sha256)
                return BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.CommandRejected, "归档长度或 SHA-256 与官方目录不符。"));
            var package = await EffectPackageTransfer.ReadSupportedArchiveFromStreamAsync(archive, cancellationToken: ct).ConfigureAwait(false);
            if (package.PackageId != packageId || package.Revision != revision || package.Profile != entry.Profile
                || package.Version != entry.Version || !package.Requires.All(EffectPackageProfiles.SupportedV2Capabilities.Contains))
                return BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.CommandRejected, "包清单身份、修订或所需能力校验失败。"));
            archive.Position = 0;
            return await publish(entry.Archive.FileName, archive).ConfigureAwait(false);
        }, CancellationToken.None);

    private async Task<Package[]> CatalogAsync(CancellationToken token)
    {
        using var bytes = await DownloadAsync("/api/v1/catalog.json", CatalogLimit, token).ConfigureAwait(false);
        var catalog = await JsonSerializer.DeserializeAsync<Catalog>(bytes, CatalogJson, token).ConfigureAwait(false);
        if (catalog is not { SchemaVersion: 1, MarketId: "makokara.official", Packages.Length: <= 4096 }
            || catalog.Packages.Any(p => p is null || !p.ValidSummary)
            || catalog.Packages.DistinctBy(p => p.PackageId).Count() != catalog.Packages.Length)
            throw new JsonException();
        return catalog.Packages;
    }

    private async Task<MemoryStream> DownloadAsync(string path, int limit, CancellationToken token)
    {
        using var response = await _client.GetAsync(Origin + path, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
        if (response.StatusCode != HttpStatusCode.OK) throw new HttpRequestException();
        if (response.Content.Headers.ContentLength > limit)
            throw new ResourceStoreException(BackendErrorCode.ResourceTooLarge, "官方市场响应超过目录或包的字节上限。");
        using var stream = await response.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
        byte[] buffer = new byte[limit + 1];
        int length = await stream.ReadAtLeastAsync(buffer, buffer.Length, throwOnEndOfStream: false, token).ConfigureAwait(false);
        if (length > limit) throw new ResourceStoreException(BackendErrorCode.ResourceTooLarge, "市场响应实际字节数超过预算。");
        return new(buffer, 0, length, writable: false, publiclyVisible: true);
    }

    private async Task<BackendOperationResult<T>> ExecuteAsync<T>(Func<CancellationToken, Task<BackendOperationResult<T>>> run,
        CancellationToken token)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        if (!await _slots.WaitAsync(0, token).ConfigureAwait(false))
            return BackendOperationResult<T>.Rejected(new(BackendErrorCode.RequestQuotaExceeded, "官方市场请求繁忙。"));
        try { return await run(timeout.Token).ConfigureAwait(false); }
        catch (ResourceStoreException error) { return BackendOperationResult<T>.Rejected(new(error.Code, error.Message)); }
        catch (EffectPackageException error)
        { return BackendOperationResult<T>.Rejected(new(BackendErrorCode.CommandRejected, "官方归档未通过效果包检查。", FailureCode: error.Code)); }
        catch (JsonException) { return BackendOperationResult<T>.Rejected(new(BackendErrorCode.CommandRejected, "官方市场目录格式不符合预期。")); }
        catch (Exception error) when (error is HttpRequestException or IOException || error is OperationCanceledException && !token.IsCancellationRequested)
        { return BackendOperationResult<T>.Rejected(new(BackendErrorCode.TaskUnavailable, "官方市场未响应、请求超时或返回不支持的响应。")); }
        finally { _slots.Release(); }
    }
}
