using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Runtime;

namespace MakoKaraGenerator.MkfxCli.Commands;

internal static class InspectCommand
{
    private static readonly HashSet<string> Flags = ["json", "quiet", "verbose", "help"];
    private static readonly HashSet<string> ValueOptions = [];

    internal static async Task<int> RunAsync(string[] args, CancellationToken cancellationToken)
    {
        var parsed = ParsedArgs.Parse(args, Flags, ValueOptions, new Dictionary<string, string> { ["h"] = "help", ["q"] = "quiet" });
        if (parsed.HasFlag("help"))
        {
            Console.WriteLine("""
                用法：mkfx inspect <效果包目录或.mkfx文件> [--json]

                解析并展示效果包的完整元数据、导出表、参数列表、能力声明与文件摘要。
                支持展开目录与打包后的 .mkfx 归档；--json 可直接供官方市场索引构建脚本消费。
                """);
            return ExitCodes.Success;
        }

        if (parsed.Positionals.Count != 1)
            throw new CliUsageException("请指定一个效果包目录或 .mkfx 文件路径。用法：mkfx inspect <路径> [--json]");

        var output = new CliOutput(parsed.HasFlag("json"), parsed.HasFlag("quiet"), parsed.HasFlag("verbose"));
        string input = Path.GetFullPath(parsed.Positionals[0]);

        EffectPackageContents contents;
        string sourceKind;
        long? archiveSizeBytes = null;
        string? archiveSha256 = null;

        if (File.Exists(input))
        {
            sourceKind = "archive";
            byte[] bytes = await File.ReadAllBytesAsync(input, cancellationToken).ConfigureAwait(false);
            archiveSizeBytes = bytes.LongLength;
            archiveSha256 = Convert.ToHexStringLower(SHA256.HashData(bytes));
            contents = await EffectPackageTransfer.ReadSupportedArchiveAsync(input, cancellationToken: cancellationToken).ConfigureAwait(false);
        }
        else if (Directory.Exists(input))
        {
            sourceKind = "directory";
            var resolved = PackagePathResolver.ResolvePackageDirectory(input);
            contents = await EffectPackageStorage.ReadSupportedDirectoryAsync(resolved.PackageDir, cancellationToken: cancellationToken).ConfigureAwait(false);
        }
        else
        {
            throw new CliUsageException($"路径不存在：{input}");
        }

        var definition = EffectPackageDefinition.Read(contents, cancellationToken);
        using var manifestDoc = JsonDocument.Parse(contents.Manifest.ToArray());
        var rawParameters = manifestDoc.RootElement.GetProperty("parameters").Clone();

        var exportsSummary = definition.Exports.Select<EffectExportDefinition, object>(e => e switch
        {
            EffectControllerDefinition c => new
            {
                id = c.Id,
                kind = "controller",
                name = c.Name,
                entryType = c.EntryType,
                bindingKinds = c.BindingKinds,
                parameters = c.ParameterIds,
                outputs = c.Outputs.Select(o => new { id = o.Id, kind = o.Kind, target = o.Target, requires = o.Requires }),
            },
            EffectGraphDefinition g => new
            {
                id = g.Id,
                kind = "graph",
                name = g.Name,
                graph = g.GraphPath,
                bindingKinds = g.BindingKinds,
                parameters = g.ParameterIds,
                outputs = g.Outputs.Select(o => new { id = o.Id, kind = o.Kind, target = o.Target, requires = o.Requires }),
            },
            EffectMaterialDefinition m => new
            {
                id = m.Id,
                kind = "material",
                name = m.Name,
                graph = m.GraphPath,
                regions = m.Regions,
                coverageMode = m.CoverageMode.ToString(),
                parameters = m.ParameterIds,
                outputs = m.Outputs.Select(o => new { id = o.Id, kind = o.Kind, target = o.Target, requires = o.Requires }),
            },
            _ => new { id = e.Id, kind = "unknown", name = e.Name },
        }).ToArray();

        string? readmeText = contents.Files
            .FirstOrDefault(f => string.Equals(f.Path, "README.md", StringComparison.OrdinalIgnoreCase))
            ?.ReadUtf8();

        var payload = new
        {
            sourceKind,
            sourcePath = input,
            packageVersion = contents.Profile.PackageVersion,
            packageId = contents.PackageId,
            name = contents.Name,
            version = contents.Version,
            sdkVersion = contents.Profile.SdkVersion,
            shaderProfile = contents.Profile.ShaderProfile,
            revision = contents.Revision,
            archiveSizeBytes,
            archiveSha256,
            lineExitDurationUs = contents.LineExitDurationUs,
            requires = contents.Requires,
            emitters = contents.Emitters.Select(em => new { id = em.Id, kind = em.Kind, maxLifetimeUs = em.MaxLifetimeUs }),
            exports = exportsSummary,
            parameters = rawParameters,
            glyphSets = contents.GlyphSets.IsEmpty ? null : contents.GlyphSets.Select(set => new
            {
                id = set.Id, glyphCount = set.Glyphs.Length, columns = set.Columns, rows = set.Rows,
                unitsPerEm = set.UnitsPerEm, padding = set.Padding, layers = set.Layers.OrderBy(p => p.Key, StringComparer.Ordinal).ToDictionary(),
            }),
            files = contents.Files.Select(f => new { path = f.Path, role = f.Role, sizeBytes = f.Content.Length, sha256 = f.Sha256 }),
            readme = readmeText,
        };

        if (output.JsonMode)
        {
            output.WriteJson(payload);
        }
        else
        {
            output.Info($"Package  : {contents.Name} ({contents.PackageId}) v{contents.Version}");
            output.Info($"Contract : packageVersion={contents.Profile.PackageVersion}  sdk={contents.Profile.SdkVersion}  shaderProfile={contents.Profile.ShaderProfile}");
            output.Info($"Revision : {contents.Revision}");
            if (archiveSizeBytes is not null)
                output.Info($"Archive  : {archiveSizeBytes:N0} bytes  sha256={archiveSha256}");
            output.Info($"LineExit : {contents.LineExitDurationUs} us");
            output.Info($"Requires : {(contents.Requires.IsEmpty ? "(none)" : string.Join(", ", contents.Requires))}");
            foreach (var set in contents.GlyphSets)
                output.Info($"GlyphSet : {set.Id}  glyphs={set.Glyphs.Length}  atlas={set.Columns}x{set.Rows}  layers={string.Join(",", set.Layers.Keys.Order(StringComparer.Ordinal))}");
            output.Info($"Exports  : {definition.Exports.Length}");
            foreach (var e in definition.Exports)
            {
                string kind = e switch
                {
                    EffectControllerDefinition => "controller",
                    EffectGraphDefinition => "graph",
                    EffectMaterialDefinition => "material",
                    _ => "other",
                };
                output.Info($"  - {e.Id} [{kind}] \"{e.Name}\"  outputs={string.Join(",", e.Outputs.Select(o => $"{o.Kind}:{o.Target}"))}");
            }
            output.Info($"Params   : {definition.Parameters.Length}  Files: {contents.Files.Length}");
        }

        return ExitCodes.Success;
    }
}
