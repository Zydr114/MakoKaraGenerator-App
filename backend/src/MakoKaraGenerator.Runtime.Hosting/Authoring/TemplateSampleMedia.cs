using System.Security.Cryptography;
using MakoKaraGenerator.Media;
using SkiaSharp;

namespace MakoKaraGenerator.Runtime.Hosting.Authoring;

/// <summary>进程内共享缓存的工坊试样媒体及预计算内容摘要，避免每次试样/缩略图重复生成 WAV 与 DSP 分析。</summary>
public sealed record CachedTemplateSampleMedia(
    string DirectoryPath,
    TemplateSampleResources Resources,
    string AudioSha256,
    long AudioByteLength,
    string BackgroundSha256,
    long BackgroundByteLength);

/// <summary>工坊固定试样的自有音频和测试背景；不接受当前工程媒体。</summary>
public static class TemplateSampleMedia
{
    private static readonly object SharedGate = new();
    private static Task<CachedTemplateSampleMedia>? _sharedTask;
    private static string? _sharedDirectory;
    private static bool _cleanupRegistered;

    /// <summary>获取进程级共享的固定试样媒体与预计算摘要；并发调用仅执行一次生成与音频分析。</summary>
    public static Task<CachedTemplateSampleMedia> GetSharedAsync(CancellationToken cancellationToken = default)
    {
        Task<CachedTemplateSampleMedia> task;
        lock (SharedGate)
        {
            if (_sharedTask is not null && !IsReusable(_sharedTask))
                _sharedTask = null;
            if (_sharedTask is null)
            {
                if (!_cleanupRegistered)
                {
                    _cleanupRegistered = true;
                    AppDomain.CurrentDomain.ProcessExit += static (_, _) => TryDeleteDirectory(_sharedDirectory);
                }
                string directory = Path.Combine(Path.GetTempPath(),
                    $"makokara-template-sample-cache-{Environment.ProcessId}-{Guid.NewGuid():N}");
                _sharedDirectory = directory;
                _sharedTask = BuildSharedAsync(directory);
            }
            task = _sharedTask;
        }
        return cancellationToken.CanBeCanceled ? task.WaitAsync(cancellationToken) : task;
    }

    private static bool IsReusable(Task<CachedTemplateSampleMedia> task)
    {
        if (task.IsFaulted || task.IsCanceled) return false;
        if (!task.IsCompletedSuccessfully) return true;
        CachedTemplateSampleMedia cached = task.Result;
        return File.Exists(cached.Resources.AudioPath) && File.Exists(cached.Resources.BackgroundPath);
    }

    private static async Task<CachedTemplateSampleMedia> BuildSharedAsync(string directory)
    {
        try
        {
            TemplateSampleResources resources = await CreateAsync(directory, CancellationToken.None).ConfigureAwait(false);
            var (audioSha, audioLength) = await HashFileAsync(resources.AudioPath).ConfigureAwait(false);
            var (bgSha, bgLength) = await HashFileAsync(resources.BackgroundPath).ConfigureAwait(false);
            return new(directory, resources, audioSha, audioLength, bgSha, bgLength);
        }
        catch
        {
            TryDeleteDirectory(directory);
            throw;
        }
    }

    private static async Task<(string Sha256, long ByteLength)> HashFileAsync(string path)
    {
        await using FileStream stream = new(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        return (Convert.ToHexStringLower(await SHA256.HashDataAsync(stream).ConfigureAwait(false)), stream.Length);
    }

    private static void TryDeleteDirectory(string? directory)
    {
        if (string.IsNullOrWhiteSpace(directory)) return;
        try { if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true); }
        catch { /* 进程退出清理尽力而为 */ }
    }

    /// <summary>生成5秒PCM和背景并接受真实音频分析；目录由调用者拥有。</summary>
    public static async Task<TemplateSampleResources> CreateAsync(string directory, CancellationToken cancellationToken)
    {
        Directory.CreateDirectory(directory);
        string audio = Path.Combine(directory, "sample.wav");
        string background = Path.Combine(directory, "background.png");
        await Task.Run(() =>
        {
            cancellationToken.ThrowIfCancellationRequested();
            // 标准48k单声道PCM：每秒轻柔节拍，2.0～2.7秒留真实空档（对应多行前奏区）。
            const int rate = 48_000;
            int count = (int)(TemplateSampleScene.DurationUs * rate / 1_000_000);
            using (var writer = new BinaryWriter(File.Create(audio)))
            {
                writer.Write("RIFF"u8); writer.Write(36 + count * 2); writer.Write("WAVEfmt "u8);
                writer.Write(16); writer.Write((short)1); writer.Write((short)1); writer.Write(rate);
                writer.Write(rate * 2); writer.Write((short)2); writer.Write((short)16); writer.Write("data"u8); writer.Write(count * 2);
                for (int index = 0; index < count; index++)
                {
                    if (index % rate == 0) cancellationToken.ThrowIfCancellationRequested();
                    double time = (double)index / rate;
                    double pulse = time is >= 2.0 and < 2.7 ? 0 : Math.Exp(-12 * (time % 1));
                    writer.Write((short)(Math.Sin(2 * Math.PI * 220 * time) * pulse * 2_800));
                }
            }
            using var bitmap = new SKBitmap(1280, 720);
            using var canvas = new SKCanvas(bitmap);
            canvas.Clear(new SKColor(24, 31, 48));
            using var paint = new SKPaint { Color = new(45, 75, 108) };
            for (int x = 0; x < 1280; x += 160)
                for (int y = 0; y < 720; y += 160)
                    if ((x / 160 + y / 160) % 2 == 0) canvas.DrawRect(x, y, 160, 160, paint);
            using var encoded = bitmap.Encode(SKEncodedImageFormat.Png, 100);
            using var stream = File.Create(background);
            encoded.SaveTo(stream);
        }, cancellationToken).ConfigureAwait(false);
        AudioFeatureAnalysis analysis = await AudioFeatureAnalyzer.CreateDefault().AnalyzeAsync(audio, cancellationToken).ConfigureAwait(false);
        return new(audio, background, analysis.ToSourceData());
    }
}
