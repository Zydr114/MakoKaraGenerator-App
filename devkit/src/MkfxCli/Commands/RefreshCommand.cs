using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Runtime;

namespace MakoKaraGenerator.MkfxCli.Commands;

internal static class RefreshCommand
{
    private static readonly HashSet<string> Flags = ["json", "quiet", "verbose", "help"];
    private static readonly HashSet<string> ValueOptions = [];

    internal static int Run(ReadOnlySpan<string> args)
    {
        var parsed = ParsedArgs.Parse(args, Flags, ValueOptions, new Dictionary<string, string> { ["h"] = "help", ["q"] = "quiet" });
        if (parsed.HasFlag("help"))
        {
            Console.WriteLine("""
                用法：mkfx refresh <效果包目录> [...] [--json]

                重新计算并更新 manifest.json 中 files[].sha256，按规范 JSON 格式写回。
                支持传入 effect-name/（自动识别 package/）或直接传入包含 manifest.json 的目录。
                """);
            return ExitCodes.Success;
        }

        if (parsed.Positionals.Count == 0)
            throw new CliUsageException("请至少指定一个效果包目录。用法：mkfx refresh <效果包目录>");

        var output = new CliOutput(parsed.HasFlag("json"), parsed.HasFlag("quiet"), parsed.HasFlag("verbose"));
        List<object> results = [];
        bool anyFailed = false;

        foreach (string targetArg in parsed.Positionals)
        {
            var resolved = PackagePathResolver.ResolvePackageDirectory(targetArg);
            var report = ManifestHelper.Refresh(resolved.PackageDir, writeChanges: true);
            bool ok = report.Problems.Count == 0;
            anyFailed |= !ok;

            results.Add(new
            {
                name = resolved.DisplayName,
                packageDir = resolved.PackageDir,
                ok,
                totalFiles = report.TotalFiles,
                manifestChanged = report.ManifestChanged,
                updatedFiles = report.UpdatedFiles,
                problems = report.Problems,
            });

            if (!output.JsonMode)
            {
                if (ok)
                {
                    string detail = report.UpdatedFiles.Count > 0
                        ? $"已更新 {report.UpdatedFiles.Count} 项摘要 ({string.Join(", ", report.UpdatedFiles)})"
                        : (report.ManifestChanged ? "已规范化 manifest.json 格式" : "摘要已是最新");
                    output.Info($"{resolved.DisplayName}: {detail}");
                }
                else
                {
                    output.Error($"{resolved.DisplayName}: 失败");
                    foreach (string p in report.Problems)
                        output.Error("  - " + p);
                }
            }
        }

        if (output.JsonMode)
            output.WriteJson(new { ok = !anyFailed, packages = results });

        return anyFailed ? ExitCodes.ValidationFailed : ExitCodes.Success;
    }
}
