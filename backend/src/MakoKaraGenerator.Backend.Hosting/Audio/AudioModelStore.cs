using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Media;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>Content-addressed model files and strictly validated JSON metadata.</summary>
public sealed class AudioModelStore
{
    public const int MaxDelegatedModelBytes = 128 * 1024 * 1024;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private static readonly HttpClient Downloads = new() { Timeout = TimeSpan.FromMinutes(30) };
    private readonly string _root;
    private readonly object _gate = new();
    private readonly Dictionary<string, MdxModelDto> _models;
    private readonly HashSet<string> _bundledDownloads;

    public AudioModelStore(string stateRoot)
    {
        _root = Path.Combine(stateRoot, "audio-models");
        Directory.CreateDirectory(_root);
        ProjectDirectoryHandles.EnsurePathHasNoLinks(_root);
        using Stream catalog = typeof(AudioModelStore).Assembly.GetManifestResourceStream(
            "MakoKaraGenerator.Backend.Hosting.Audio.audio-models.json") ?? throw new IOException("缺少模型参数目录。");
        _models = JsonSerializer.Deserialize<MdxModelDto[]>(catalog, Json)!.ToDictionary(model => model.Id, StringComparer.Ordinal);
        // Local profile metadata must never extend the list of permitted network destinations.
        _bundledDownloads = _models.Values.Where(model => model.DownloadUrl is not null)
            .Select(model => model.Id).ToHashSet(StringComparer.Ordinal);
        foreach (string path in Directory.EnumerateFiles(_root, "*.json"))
        {
            ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
            var model = JsonSerializer.Deserialize<MdxModelDto>(File.ReadAllBytes(path), Json) ?? throw new IOException("模型元数据无效。");
            Definition(model).Validate();
            _models.TryAdd(model.Id, model);
        }
    }

    public AudioModelsResponse Read()
    {
        lock (_gate)
            return new(_models.Values.Select(model =>
            {
                FileInfo file = new(ModelPath(model));
                return new AudioModelStateDto(model, file.Exists && file.LinkTarget is null, file.Exists ? file.Length : 0);
            }).ToArray());
    }

    public bool IsBundledDownload(string id) => _bundledDownloads.Contains(id);

    private static void CheckGrant(Func<bool>? canPublish)
    {
        if (canPublish is not null && !canPublish())
            throw new ResourceStoreException(BackendErrorCode.ReadOnlySession, "用户已暂停或撤销写入。");
    }

    public AudioModelStateDto Register(MdxModelDto model, Func<bool>? canPublish = null)
    {
        Definition(model).Validate();
        lock (_gate)
        {
            if (_models.TryGetValue(model.Id, out var existing))
            {
                if (existing != model) throw new ArgumentException("模型 ID 已绑定另一份元数据，请使用新的 ID。");
                return Read().Models.Single(item => item.Model.Id == model.Id);
            }
            if (model.DownloadUrl is not null)
                throw new ArgumentException("自定义模型请导入本地文件。下载地址由内置模型目录提供。");
            string target = Path.Combine(_root, model.Id + ".json");
            string temporary = target + "." + Guid.NewGuid().ToString("N") + ".part";
            try
            {
                File.WriteAllBytes(temporary, JsonSerializer.SerializeToUtf8Bytes(model, Json));
                CheckGrant(canPublish);
                File.Move(temporary, target);
                _models.Add(model.Id, model);
            }
            finally { File.Delete(temporary); }
            return new(model, false, 0);
        }
    }

    public MdxModelDto Get(string id, string? stage = null)
    {
        lock (_gate)
        {
            if (!_models.TryGetValue(id, out var model) || stage is not null && model.Stage != stage)
                throw new ArgumentException("所选 MDX-Net 模型不存在或分离阶段不匹配。");
            return model;
        }
    }

    public bool IsAvailable(MdxModelDto model) => new FileInfo(ModelPath(model)) is { Exists: true, LinkTarget: null };
    public string ModelPath(MdxModelDto model) => Path.Combine(_root, model.Sha256 + ".onnx");

    public async Task<AudioModelStateDto> ImportAsync(string id, Stream source, CancellationToken token,
        Func<bool>? canPublish = null)
    {
        var model = Get(id);
        string target = ModelPath(model);
        string temporary = Path.Combine(_root, Guid.NewGuid().ToString("N") + ".part");
        try
        {
            await using (FileStream output = new(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, useAsync: true))
            {
                using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
                byte[] buffer = new byte[65536];
                int count;
                while ((count = await source.ReadAsync(buffer, token).ConfigureAwait(false)) != 0)
                {
                    CheckGrant(canPublish);
                    if (canPublish is not null && output.Length > MaxDelegatedModelBytes - count)
                        throw new ResourceStoreException(BackendErrorCode.ResourceTooLarge, "模型不能超过 128 MiB。");
                    hash.AppendData(buffer, 0, count);
                    await output.WriteAsync(buffer.AsMemory(0, count), token).ConfigureAwait(false);
                }
                if (output.Length == 0 || Convert.ToHexStringLower(hash.GetHashAndReset()) != model.Sha256)
                    throw new IOException("模型 SHA-256 校验失败，请选择与参数 JSON 匹配的 ONNX 文件。");
                await output.FlushAsync(token).ConfigureAwait(false);
                output.Flush(flushToDisk: true);
            }
            token.ThrowIfCancellationRequested();
            // Concurrent identical imports may safely converge on the same immutable content.
            ProjectDirectoryHandles.EnsurePathHasNoLinks(target);
            bool verifyExisting = false;
            lock (_gate)
            {
                CheckGrant(canPublish);
                try { File.Move(temporary, target, overwrite: true); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException && File.Exists(target))
                { verifyExisting = true; }
            }
            if (verifyExisting) await VerifyAsync(model, token).ConfigureAwait(false);
            return new(model, true, new FileInfo(target).Length);
        }
        finally { File.Delete(temporary); }
    }

    public async Task<AudioModelStateDto> DownloadAsync(string id, CancellationToken token, Func<bool>? canPublish = null)
    {
        var model = Get(id);
        if (model.DownloadUrl is null || (canPublish is not null && !IsBundledDownload(id)))
            throw new ArgumentException("此模型需导入本地 ONNX 文件。");
        CheckGrant(canPublish);
        using var response = await Downloads.GetAsync(model.DownloadUrl, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        await using Stream source = await response.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
        return await ImportAsync(id, source, token, canPublish).ConfigureAwait(false);
    }

    public async Task VerifyAsync(MdxModelDto model, CancellationToken token)
    {
        string path = ModelPath(model);
        ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
        await using FileStream source = new(path, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, useAsync: true);
        if (Convert.ToHexStringLower(await SHA256.HashDataAsync(source, token).ConfigureAwait(false)) != model.Sha256)
            throw new IOException("已存模型 SHA-256 校验失败，请重新导入或下载。");
    }

    public static MdxModelDefinition Definition(MdxModelDto model) => new(model.Id, model.Name, model.Sha256,
        model.Nfft, model.DimF, model.DimT, model.Compensation, model.PrimaryStem, model.Stage, model.DownloadUrl);
}
