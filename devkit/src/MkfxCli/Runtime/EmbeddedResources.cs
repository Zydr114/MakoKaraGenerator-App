using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using MakoKaraGenerator.MkfxCli.Cli;

namespace MakoKaraGenerator.MkfxCli.Runtime;

internal static class EmbeddedResources
{
    private const string ScriptRefsBundleResource = "MkfxCli.Assets.script-refs-bundle.zip";
    private static string? _cacheRootOverride;

    internal static void SetCacheRootOverride(string path)
    {
        if (string.IsNullOrWhiteSpace(path))
            throw new ArgumentException("缓存目录路径不能为空。", nameof(path));
        _cacheRootOverride = Path.GetFullPath(path);
    }

    internal static string GetUserCacheRoot()
    {
        if (!string.IsNullOrWhiteSpace(_cacheRootOverride))
            return _cacheRootOverride;

        string? mkfxCache = Environment.GetEnvironmentVariable("MKFX_CACHE_DIR");
        if (!string.IsNullOrWhiteSpace(mkfxCache))
            return Path.GetFullPath(mkfxCache);

        if (OperatingSystem.IsWindows())
        {
            string? local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (!string.IsNullOrWhiteSpace(local))
                return Path.Combine(local, "mkfx-cli");
        }
        else
        {
            string? xdg = Environment.GetEnvironmentVariable("XDG_CACHE_HOME");
            if (!string.IsNullOrWhiteSpace(xdg))
                return Path.Combine(xdg, "mkfx-cli");
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            if (!string.IsNullOrWhiteSpace(home))
                return Path.Combine(home, ".cache", "mkfx-cli");
        }
        return Path.Combine(Path.GetTempPath(), "mkfx-cli");
    }

    /// <summary>
    /// 解析脚本编译参考程序集目录（net10.0）。
    /// 若磁盘已有随包分发的 script-refs/net10.0 则优先复用；否则按内容哈希自动解包内嵌 ZIP 到缓存目录。
    /// </summary>
    internal static string EnsureScriptRefsDirectory()
    {
        string localRefs = Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0");
        string localSdk = Path.Combine(AppContext.BaseDirectory, "script-refs", "sdk", "MakoKaraGenerator.Scripting.Abstractions.dll");
#pragma warning disable IL3000 // 单文件部署下 Assembly.Location 为空，显式检查 localSdk 决定是否走内嵌解包
        bool hasSdkLocation = !string.IsNullOrWhiteSpace(typeof(MakoKaraGenerator.Scripting.TokenId).Assembly.Location);
#pragma warning restore IL3000
        if (Directory.Exists(localRefs) && File.Exists(Path.Combine(localRefs, "System.Runtime.dll"))
            && (hasSdkLocation || File.Exists(localSdk)))
        {
            return localRefs;
        }

        using Stream? stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(ScriptRefsBundleResource);
        if (stream is null)
            throw new InvalidOperationException($"内嵌资源缺失：{ScriptRefsBundleResource}");

        using MemoryStream buffer = new();
        stream.CopyTo(buffer);
        byte[] zipBytes = buffer.ToArray();
        string hash = Convert.ToHexStringLower(SHA256.HashData(zipBytes))[..16];

        string targetRoot = Path.Combine(GetUserCacheRoot(), "refs", hash);
        string readyMarker = Path.Combine(targetRoot, ".ready");
        string net10Dir = Path.Combine(targetRoot, "net10.0");
        if (File.Exists(readyMarker) && Directory.Exists(net10Dir))
            return net10Dir;

        string parent = Path.GetDirectoryName(targetRoot)!;
        Directory.CreateDirectory(parent);
        string staging = Path.Combine(parent, ".stage-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(staging);
            using (MemoryStream zipStream = new(zipBytes, writable: false))
            using (ZipArchive archive = new(zipStream, ZipArchiveMode.Read))
            {
                archive.ExtractToDirectory(staging, overwriteFiles: true);
            }
            File.WriteAllText(Path.Combine(staging, ".ready"), hash);
            try
            {
                Directory.Move(staging, targetRoot);
            }
            catch (IOException) when (File.Exists(readyMarker) && Directory.Exists(net10Dir))
            {
                // 并发进程已完成解包
            }
        }
        finally
        {
            if (Directory.Exists(staging))
            {
                try { Directory.Delete(staging, recursive: true); }
                catch { /* ignore temp cleanup failure */ }
            }
        }

        return net10Dir;
    }

    internal static bool TryEnsurePresetBackgroundPath(string spec, int width, int height, out string path)
    {
        if (BackgroundPresetRenderer.TryNormalizePresetName(spec, out string canonical))
        {
            path = BackgroundPresetRenderer.EnsurePresetPath(canonical, width, height);
            return true;
        }
        path = string.Empty;
        return false;
    }

    // --background 的显式相对路径从当前目录开始。保留旧版相对配置目录的背景图。
    internal static string? ResolveBackgroundOption(string? option, string? scenarioDirectory, CliOutput output)
    {
        if (string.IsNullOrWhiteSpace(option) || option.ToLowerInvariant() is "none" or "solid" or "checkerboard"
            || BackgroundPresetRenderer.TryNormalizePresetName(option, out _)) return option;
        var (path, warning) = ResolveFile(option, Directory.GetCurrentDirectory(), scenarioDirectory);
        if (warning != null) output.Error(warning);
        if (!File.Exists(path)) throw new CliUsageException($"找不到背景图片 {path}");
        return path;
    }

    private static (string Path, string? Warning) ResolveFile(string input, string? preferred, string? legacy)
    {
        string path = Path.GetFullPath(input, preferred ?? Directory.GetCurrentDirectory());
        if (Path.IsPathRooted(input) || preferred == null || legacy == null) return (path, null);
        string fallback = Path.GetFullPath(input, legacy);
        if (string.Equals(path, fallback, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal)
            || !File.Exists(fallback)) return (path, null);
        return File.Exists(path)
            ? (path, $"警告：两个目录存在同名资源，采用 {path}，忽略 {fallback}。")
            : (fallback, $"警告：未找到 {path}，按旧版路径规则采用 {fallback}。请更新配置或使用绝对路径。");
    }
}
