using System.Text.Json;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Runtime;

namespace MakoKaraGenerator.MkfxCli.Commands;

internal static class ApiCommand
{
    internal static int Run(ReadOnlySpan<string> args)
    {
        var parsed = ParsedArgs.Parse(args, new HashSet<string> { "json", "exact", "help", "quiet", "verbose" },
            new HashSet<string>(), new Dictionary<string, string> { ["h"] = "help", ["q"] = "quiet" });
        if (parsed.HasFlag("help"))
        {
            Console.WriteLine("""
                用法：mkfx api <类型名|成员名|类型.成员名|能力名> [--exact] [--json]

                从本机脚本 SDK 查询签名、重载、参数类型与说明。查询类型会展开直接成员。
                优先精确匹配，未命中时按子串查找。均忽略大小写。可用 --exact 禁用子串查找。
                清单提示按已整理的调用与目标列出。未列出 contract 时仍须核对 SDK 文档。
                示例：
                  mkfx api RequestReplacement --json
                  mkfx api TextOutput.RequestReplacement --exact
                  mkfx api Mesh.FragmentsPadded
                  mkfx api TextTarget
                """);
            return ExitCodes.Success;
        }

        var output = new CliOutput(parsed.HasFlag("json"), parsed.HasFlag("quiet"), parsed.HasFlag("verbose"));
        string sdkVersion = EffectPackageProfiles.V2.SdkVersion;
        if (parsed.Positionals.Count != 1 || string.IsNullOrWhiteSpace(parsed.Positionals[0]))
        {
            const string usage = "请指定一个查询名称，例如 mkfx api RequestReplacement。";
            if (output.JsonMode) output.WriteJson(new { ok = false, sdkVersion, error = usage });
            else output.Error(usage);
            return ExitCodes.UsageError;
        }

        string query = parsed.Positionals[0].Trim();
        var index = new SdkApiIndex();
        var (match, hits) = index.Search(query, parsed.HasFlag("exact"));
        var results = hits.Select(index.Describe).Select(item => new
        {
            item.Kind, item.Name, item.DeclaringType, item.Namespace, item.Signature,
            item.ReturnType, item.Parameters, item.Summary, item.Remarks,
            apiRequirement = SdkApiRevision.Requirement(item.DeclaringType, item.Name),
            contract = ApiContracts.Lookup(item.DeclaringType, item.Name, item.Signature),
        }).ToArray();
        bool ok = results.Length > 0;
        string? error = ok ? null : $"SDK {sdkVersion} 未找到 “{query}”。可尝试较短的类型名或成员名。";
        if (output.JsonMode) output.WriteJson(new { ok, sdkVersion, query, match, results, error });
        else if (!ok) output.Error(error!);
        else
        {
            output.Info($"SDK {sdkVersion} · {results.Length} 项 · {match}");
            foreach (var result in results)
            {
                output.Info($"\n{result.Namespace}\n{result.Signature}");
                if (result.Summary != null) output.Info(result.Summary);
                if (result.Remarks != null) output.Info(result.Remarks);
                if (result.Parameters != null)
                    foreach (var parameter in result.Parameters)
                        output.Info($"  {parameter.Name}  {parameter.FullType}");
                if (result.apiRequirement is { } required)
                    output.Info($"  顶层 requires  {required}");
                if (result.contract is not { } contract) continue;
                if (contract.Requires.Length > 0)
                    output.Info($"  requires  {string.Join(", ", contract.Requires)}");
                foreach (var option in contract.Outputs)
                    output.Info($"  outputs   {option.Kind}/{option.Target}  [{string.Join(", ", option.Requires)}]");
                output.Info(contract.Notes);
                if (contract.ManifestExample != null)
                    output.Info(JsonSerializer.Serialize(contract.ManifestExample, CliOutput.JsonOptions));
            }
        }
        return ok ? ExitCodes.Success : ExitCodes.ValidationFailed;
    }
}
