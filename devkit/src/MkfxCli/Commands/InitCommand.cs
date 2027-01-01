using System.Text;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.MkfxCli.Verification;

namespace MakoKaraGenerator.MkfxCli.Commands;

internal static class InitCommand
{
    private static readonly HashSet<string> Flags = ["flat", "force", "json", "quiet", "verbose", "help"];
    private static readonly HashSet<string> ValueOptions = ["template", "id", "name"];

    internal static int Run(ReadOnlySpan<string> args)
    {
        var parsed = ParsedArgs.Parse(args, Flags, ValueOptions,
            new Dictionary<string, string> { ["h"] = "help", ["q"] = "quiet", ["t"] = "template" });
        if (parsed.HasFlag("help"))
        {
            Console.WriteLine("""
                用法：mkfx init <目标目录> [--template controller|visual|graph|material|hybrid] [--id <packageId>] [--name <显示名>] [--flat] [--force] [--json]

                生成可直接通过编译准入与 Vulkan 渲染验证的 SDK v2 效果包骨架。
                生成 verify.json 时，按包 ID 选取背景写入首个变体的 preview.background。验证基准背景保持不变。
                  -t, --template  模板类型：controller（默认）、visual（含画布晚期绘制与 lineExit）、graph、material、hybrid
                  --id            manifest.json 中的 packageId（默认按目录名生成 author.<slug>）
                  --name          显示名称（默认取目录名）
                  --flat          直接写入 <目标目录>/manifest.json；默认使用 <目标目录>/{package/, verify.json} 隔离结构
                  --force         允许写入非空目录
                """);
            return ExitCodes.Success;
        }

        if (parsed.Positionals.Count != 1)
            throw new CliUsageException("请指定目标目录。用法：mkfx init <目标目录> [--template controller|visual|graph|material|hybrid]");

        string template = (parsed.GetOption("template") ?? "controller").ToLowerInvariant();
        if (template is not ("controller" or "visual" or "graph" or "material" or "hybrid"))
            throw new CliUsageException($"不支持的模板类型：{template}（支持 controller / visual / graph / material / hybrid）。");

        bool flat = parsed.HasFlag("flat");
        bool force = parsed.HasFlag("force");
        var output = new CliOutput(parsed.HasFlag("json"), parsed.HasFlag("quiet"), parsed.HasFlag("verbose"));

        string rootDir = Path.GetFullPath(parsed.Positionals[0]);
        if (Directory.Exists(rootDir) && Directory.EnumerateFileSystemEntries(rootDir).Any() && !force)
            throw new CliUsageException($"目标目录非空：{rootDir}（如需覆写请添加 --force）。");

        string folderName = Path.GetFileName(rootDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
        var (slug, manifest, contents) = EffectPackageScaffold.CreateSource(
            template, folderName, parsed.GetOption("id"), parsed.GetOption("name"));
        string packageId = contents.PackageId;
        string packageDir = flat ? rootDir : Path.Combine(rootDir, "package");
        Directory.CreateDirectory(packageDir);
        File.WriteAllText(Path.Combine(packageDir, "manifest.json"), manifest, new UTF8Encoding(false));
        foreach (var file in contents.Files)
        {
            string full = Path.Combine(packageDir, file.Path.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(full)!);
            File.WriteAllBytes(full, file.Content.AsSpan());
        }

        // --force 写入已有目录时仍要拒绝未声明的文件和链接。
        var refresh = ManifestHelper.Refresh(packageDir, writeChanges: true);
        if (refresh.Problems.Count > 0)
            throw new InvalidOperationException("模板生成后摘要刷新失败：" + string.Join("; ", refresh.Problems));

        string? verifyJsonPath = null;
        if (!flat)
        {
            verifyJsonPath = Path.Combine(rootDir, "verify.json");
            File.WriteAllText(verifyJsonPath, BuildStarterVerifyJson(slug, template, packageId), new UTF8Encoding(false));
        }

        if (output.JsonMode)
        {
            output.WriteJson(new
            {
                ok = true,
                template,
                rootDir,
                packageDir,
                verifyJsonPath,
                packageId,
                exportId = slug,
                files = contents.Files.Select(file => file.Path).Append("manifest.json").Order(StringComparer.Ordinal).ToArray(),
            });
        }
        else
        {
            output.Info($"已创建 {template} 效果包骨架：{rootDir}");
            output.Info($"  PackageDir : {packageDir}");
            if (verifyJsonPath is not null)
                output.Info($"  VerifyJson : {verifyJsonPath}");
            output.Info($"  PackageId  : {packageId}  (exportId={slug})");
            output.Info($"下一步：mkfx check --compile \"{rootDir}\" && mkfx verify \"{rootDir}\"");
        }

        return ExitCodes.Success;
    }

    private static string BuildStarterVerifyJson(string slug, string template, string packageId)
    {
        string mount = template == "material" ? "material" : "instance";
        return $$"""
            {
              "schemaVersion": 1,
              "canvas": { "width": 1280, "height": 720, "fps": 30 },
              "fixture": {
                "preset": "{{DemoScene.Preset}}",
                "layout": "double",
                "background": "{{BackgroundPresetRenderer.Default}}",
                "font": "embedded",
                "audioAnalysis": "none"
              },
              "variants": [
                {
                  "name": "default",
                  "exportId": "{{slug}}",
                  "mount": "{{mount}}",
                  "binding": "project",
                  "preview": { "background": "{{BackgroundPresetRenderer.StarterPreview(packageId)}}" },
                  "overrides": {}
                }
              ]
            }
            """;
    }
}
