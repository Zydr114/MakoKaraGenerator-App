using System.ComponentModel;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting.Compilation;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    private static readonly Lazy<EditCatalog> Edits = new(() => new EditCatalog());
    private static readonly Lazy<SdkApiIndex> SdkIndex = new(() =>
        new SdkApiIndex(SdkApiIndex.CreateReferences(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"))));

    private static bool SupportsEdit(string type, bool allowLibrary) =>
        type is not null && Edits.Value.Commands.ContainsKey(type) &&
        (allowLibrary || type is not ("presetApplications.apply" or "presetApplications.update"));

    [McpServerTool(Name = "mako_describe", ReadOnly = true, OpenWorld = false)]
    [Description("省略查询列出 mako_edit 的 commandTypes、mako_command 的 standaloneCommandTypes 以及库权限下的 libraryCommandTypes。库命令使用 template.create 或 configuration.create 等查询名，传给写入工具时使用 schema 中的 type。commandType 读取指定命令的工具名和 OpenAPI schema。或用 sdkQuery（如 BeatClock.Phase）查询部署 SDK 的签名、最低 API 要求和清单建议，允许 exact、offset 和 limit（默认 25，最多 50）。静态能力不保证设备可用或脚本编译成功。")]
    public CallToolResult Describe(string bindingId, string? commandType = null, string? sdkQuery = null,
        bool? exact = null, int? offset = null, int? limit = null)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (sdkQuery is not null)
            return commandType is not null ? Invalid("commandType 与 sdkQuery 只能指定一个。") :
                DescribeSdk(sdkQuery, exact ?? false, offset ?? 0, limit ?? 25);
        if (exact is not null || offset is not null || limit is not null)
            return Invalid("exact、offset 和 limit 仅用于 sdkQuery。");
        var edits = Edits.Value;
        if (commandType is null)
            return Output(new { edits.ContractVersion, grant.AllowEdit, grant.AllowLibrary,
                commandTypes = edits.Commands.Keys.Where(type => SupportsEdit(type, grant.AllowLibrary)).Order(StringComparer.Ordinal),
                standaloneCommandTypes = edits.Standalone.Keys.Order(StringComparer.Ordinal),
                libraryCommandTypes = edits.Library.Keys.Where(_ => grant.AllowLibrary).Order(StringComparer.Ordinal) });
        if (grant.AllowLibrary && edits.Library.TryGetValue(commandType, out var library))
            return Output(new { edits.ContractVersion, grant.AllowEdit, commandType,
                tool = commandType.StartsWith("template.", StringComparison.Ordinal) ? "mako_template_write" : "mako_configuration_write",
                schema = library, components = edits.Components(library) });
        bool standalone = edits.Standalone.TryGetValue(commandType, out var schema);
        if (!standalone && (!SupportsEdit(commandType, grant.AllowLibrary) || !edits.Commands.TryGetValue(commandType, out schema)))
            return Invalid("未知或超出工程编辑范围的命令。请省略 commandType 获取支持的命令名。");
        return Output(new { edits.ContractVersion, grant.AllowEdit, commandType, tool = standalone ? "mako_command" : "mako_edit",
            schema, components = edits.Components(schema) });
    }

    private CallToolResult DescribeSdk(string query, bool exact, int offset, int limit)
    {
        if (query.Length > 256 || string.IsNullOrWhiteSpace(query) || query.Any(char.IsControl)
            || query.AsSpan().IndexOfAny('/', '\\', ':') >= 0 || query.Contains("..", StringComparison.Ordinal))
            return Invalid("sdkQuery 必须为 1 至 256 个字符的类型、成员或能力名，不接受路径。");
        if (offset < 0 || limit is < 1 or > 50) return Invalid("offset 不得为负，limit 须为 1 至 50。");
        query = query.Trim();
        try
        {
            var index = SdkIndex.Value;
            var (match, hits) = index.Search(query, exact);
            return Output(new
            {
                EffectPackageProfiles.V2.SdkVersion, EffectPackageProfiles.V2.PackageVersion, EffectPackageProfiles.V2.ShaderProfile,
                capabilities = EffectPackageProfiles.SupportedV2Capabilities.Order(StringComparer.Ordinal),
                query, match, total = hits.Length, offset, limit,
                results = hits.Skip(offset).Take(limit).Select(index.Describe),
            });
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException
            or BadImageFormatException or InvalidOperationException or System.Xml.XmlException)
        {
            return Failure(new(BackendErrorCode.TaskUnavailable, "部署的 SDK 参考集或查询索引不可用，请检查安装。"));
        }
    }

    private sealed class EditCatalog
    {
        private const string Prefix = "#/components/schemas/";
        public string ContractVersion { get; }
        public Dictionary<string, JsonElement> Commands { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, JsonElement> Standalone { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, JsonElement> Library { get; } = new(StringComparer.Ordinal);
        private readonly JsonElement _schemas;

        public EditCatalog()
        {
            using var stream = typeof(MakoTools).Assembly.GetManifestResourceStream("MakoKaraGenerator.Backend.Server.openapi.json")
                ?? throw new InvalidOperationException("Missing embedded OpenAPI contract.");
            using var spec = JsonDocument.Parse(stream);
            ContractVersion = spec.RootElement.GetProperty("info").GetProperty("version").GetString()!;
            _schemas = spec.RootElement.GetProperty("components").GetProperty("schemas").Clone();
            foreach (var (scope, name) in new[] { ("template", "TemplateLibraryCommandDtoInput"),
                         ("configuration", "ScriptConfigurationCommandDtoInput") })
                foreach (var variant in _schemas.GetProperty(name).GetProperty("oneOf").EnumerateArray())
                {
                    var command = _schemas.GetProperty(SchemaName(variant.GetProperty("$ref")));
                    // MCP accepts full template definitions only. Keep the schema in sync with the writer.
                    if (scope == "template" && command.TryGetProperty("oneOf", out var shapes))
                        command = shapes.EnumerateArray().Single(shape =>
                            shape.GetProperty("properties").TryGetProperty("definitionFormat", out var format) &&
                            format.GetProperty("const").GetString() == "full");
                    var type = command.GetProperty("properties").GetProperty("type").GetProperty("const").GetString()!;
                    Library.Add(scope + "." + type, command);
                }
            foreach (var variant in _schemas.GetProperty("ProjectEditDtoInput").GetProperty("oneOf").EnumerateArray())
            {
                var command = _schemas.GetProperty(SchemaName(variant.GetProperty("$ref")));
                var type = command.GetProperty("properties").GetProperty("type").GetProperty("const").GetString()!;
                Commands.Add(type, command);
            }
            foreach (var variant in _schemas.GetProperty("ProjectCommandDtoInput").GetProperty("oneOf").EnumerateArray())
            {
                var command = _schemas.GetProperty(SchemaName(variant.GetProperty("$ref")));
                var type = command.GetProperty("properties").GetProperty("type").GetProperty("const").GetString()!;
                if (ProjectSessionRegistry.SupportsDelegatedStandaloneCommand(type)) Standalone.Add(type, command);
            }
        }

        public JsonElement Components(JsonElement command)
        {
            Dictionary<string, JsonElement> schemas = new(StringComparer.Ordinal);
            Visit(command);
            // The GUI serializer camel-cases dictionary keys, which would break case-sensitive $ref paths.
            return JsonSerializer.SerializeToElement(new { schemas });

            void Visit(JsonElement node)
            {
                if (node.ValueKind == JsonValueKind.Array)
                {
                    foreach (var item in node.EnumerateArray()) Visit(item);
                }
                else if (node.ValueKind == JsonValueKind.Object)
                {
                    foreach (var property in node.EnumerateObject())
                    {
                        if (property.NameEquals("$ref"))
                        {
                            var name = SchemaName(property.Value);
                            if (schemas.TryAdd(name, _schemas.GetProperty(name))) Visit(schemas[name]);
                        }
                        else Visit(property.Value);
                    }
                }
            }
        }

        private static string SchemaName(JsonElement reference) =>
            reference.GetString() is { } path && path.StartsWith(Prefix, StringComparison.Ordinal)
                ? path[Prefix.Length..]
                : throw new InvalidOperationException("Expected a local OpenAPI schema reference.");
    }
}
