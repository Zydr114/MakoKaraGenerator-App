using System.Security.Cryptography;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.MkfxCli.Commands;

internal static class PackCommand
{
    private static readonly HashSet<string> Flags = ["refresh", "no-compile", "strict", "json", "quiet", "verbose", "help"];
    private static readonly HashSet<string> ValueOptions = ["output"];

    internal static async Task<int> RunAsync(string[] args, CancellationToken cancellationToken)
    {
        var parsed = ParsedArgs.Parse(args, Flags, ValueOptions,
            new Dictionary<string, string> { ["h"] = "help", ["q"] = "quiet", ["o"] = "output" });
        if (parsed.HasFlag("help"))
        {
            Console.WriteLine("""
                用法：mkfx pack <效果包目录> [...] [-o <输出目录或.mkfx路径>] [--refresh] [--no-compile] [--strict] [--json]

                调用后端原生 EffectPackageTransfer.WriteArchiveAsync 确定性导出 .mkfx 归档，并执行往返重读校验。
                  -o, --output  输出目录（默认 ./dist）或单包时的完整 .mkfx 文件路径
                  --refresh     打包前自动刷新 manifest.json 中的 files[].sha256
                  --no-compile  跳过 Roslyn 与资源准入编译（默认开启准入编译）
                  --strict      将编译及最低 API 声明警告视为失败
                """);
            return ExitCodes.Success;
        }

        if (parsed.Positionals.Count == 0)
            throw new CliUsageException("请至少指定一个效果包目录。用法：mkfx pack <效果包目录> [-o dist]");

        bool doRefresh = parsed.HasFlag("refresh");
        bool doCompile = !parsed.HasFlag("no-compile");
        bool strict = parsed.HasFlag("strict");
        string? outputOpt = parsed.GetOption("output");
        bool explicitFileOutput = outputOpt is not null && outputOpt.EndsWith(".mkfx", StringComparison.OrdinalIgnoreCase);
        if (explicitFileOutput && parsed.Positionals.Count > 1)
            throw new CliUsageException("同时打包多个效果包时，--output 必须是目录路径而不能是单个 .mkfx 文件。");

        var output = new CliOutput(parsed.HasFlag("json"), parsed.HasFlag("quiet"), parsed.HasFlag("verbose"));

        ScriptCompiler? compiler = null;
        if (doCompile)
        {
            string refsDir = EmbeddedResources.EnsureScriptRefsDirectory();
            string cacheDir = Path.Combine(EmbeddedResources.GetUserCacheRoot(), "script-cache");
            Directory.CreateDirectory(cacheDir);
            compiler = new ScriptCompiler(refsDir, cacheDir);
        }

        List<object> packed = [];
        bool anyFailed = false;

        foreach (string arg in parsed.Positionals)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var resolved = PackagePathResolver.ResolvePackageDirectory(arg);
            try
            {
                if (doRefresh)
                {
                    var refreshed = ManifestHelper.Refresh(resolved.PackageDir, writeChanges: true);
                    if (refreshed.Problems.Count > 0)
                        throw new InvalidOperationException(string.Join("; ", refreshed.Problems));
                }

                var check = await CheckCommand.CheckSingleAsync(resolved, compiler, strict, cancellationToken).ConfigureAwait(false);
                if (!check.Ok)
                {
                    anyFailed = true;
                    packed.Add(new { name = resolved.DisplayName, ok = false, errors = check.Errors, diagnostics = check.Diagnostics });
                    if (!output.JsonMode)
                    {
                        output.Error($"{resolved.DisplayName}: 打包前校验失败");
                        foreach (string err in check.Errors) output.Error("  - " + err);
                        foreach (var d in check.Diagnostics)
                            output.Error(d.Format());
                    }
                    continue;
                }

                var contents = await EffectPackageStorage.ReadSupportedDirectoryAsync(resolved.PackageDir, cancellationToken: cancellationToken).ConfigureAwait(false);

                string targetPath;
                if (explicitFileOutput)
                {
                    targetPath = Path.GetFullPath(outputOpt!);
                }
                else
                {
                    string outDir = Path.GetFullPath(outputOpt ?? Path.Combine(Directory.GetCurrentDirectory(), "dist"));
                    targetPath = Path.Combine(outDir, resolved.DisplayName + ".mkfx");
                }

                Directory.CreateDirectory(Path.GetDirectoryName(targetPath)!);
                await EffectPackageTransfer.WriteArchiveAsync(targetPath, contents, cancellationToken).ConfigureAwait(false);

                // 往返校验
                var reloaded = await EffectPackageTransfer.ReadSupportedArchiveAsync(targetPath, cancellationToken: cancellationToken).ConfigureAwait(false);
                if (reloaded.PackageId != contents.PackageId || reloaded.Revision != contents.Revision)
                    throw new InvalidOperationException("归档往返重读后 PackageId 或 Revision 不一致。");

                byte[] archiveBytes = await File.ReadAllBytesAsync(targetPath, cancellationToken).ConfigureAwait(false);
                string archiveSha256 = Convert.ToHexStringLower(SHA256.HashData(archiveBytes));

                packed.Add(new
                {
                    name = resolved.DisplayName,
                    ok = true,
                    packageId = contents.PackageId,
                    version = contents.Version,
                    revision = contents.Revision,
                    outputPath = targetPath,
                    sizeBytes = archiveBytes.LongLength,
                    archiveSha256,
                    diagnostics = check.Diagnostics,
                });

                if (!output.JsonMode)
                {
                    foreach (var d in check.Diagnostics)
                        output.Info(d.Format());
                    output.Info($"{resolved.DisplayName}: 已打包 -> {targetPath} ({archiveBytes.LongLength:N0} bytes, sha256={archiveSha256[..16]}…)");
                }
            }
            catch (Exception ex)
            {
                anyFailed = true;
                packed.Add(new { name = resolved.DisplayName, ok = false, errors = new[] { ex.Message } });
                if (!output.JsonMode)
                    output.Error($"{resolved.DisplayName}: 打包失败 — {ex.Message}");
            }
        }

        if (output.JsonMode)
            output.WriteJson(new { ok = !anyFailed, packages = packed });

        return anyFailed ? ExitCodes.ValidationFailed : ExitCodes.Success;
    }
}
