using System.ComponentModel;
using System.Text.Json;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    private static readonly Lazy<EditCatalog> Edits = new(() => new EditCatalog());

    private static bool SupportsEdit(string type, bool allowLibrary) =>
        type is not null && Edits.Value.Commands.ContainsKey(type) &&
        (allowLibrary || type is not ("presetApplications.apply" or "presetApplications.update"));

    [McpServerTool(Name = "mako_describe", ReadOnly = true, OpenWorld = false)]
    [Description("省略 commandType 列出可用于工程内编辑的命令名。指定命令名读取单项 OpenAPI schema 和所需 components.schemas。allowEdit 表示当前授权是否允许写入。")]
    public CallToolResult Describe(string bindingId, string? commandType = null)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        var edits = Edits.Value;
        if (commandType is null)
            return Output(new { edits.ContractVersion, grant.AllowEdit, grant.AllowLibrary,
                commandTypes = edits.Commands.Keys.Where(type => SupportsEdit(type, grant.AllowLibrary)).Order(StringComparer.Ordinal) });
        if (!SupportsEdit(commandType, grant.AllowLibrary) || !edits.Commands.TryGetValue(commandType, out var schema))
            return Invalid("未知或超出工程编辑范围的命令。请省略 commandType 获取支持的命令名。");
        return Output(new { edits.ContractVersion, grant.AllowEdit, commandType, schema, components = edits.Components(schema) });
    }

    private sealed class EditCatalog
    {
        private const string Prefix = "#/components/schemas/";
        public string ContractVersion { get; }
        public Dictionary<string, JsonElement> Commands { get; } = new(StringComparer.Ordinal);
        private readonly JsonElement _schemas;

        public EditCatalog()
        {
            using var stream = typeof(MakoTools).Assembly.GetManifestResourceStream("MakoKaraGenerator.Backend.Server.openapi.json")
                ?? throw new InvalidOperationException("Missing embedded OpenAPI contract.");
            using var spec = JsonDocument.Parse(stream);
            ContractVersion = spec.RootElement.GetProperty("info").GetProperty("version").GetString()!;
            _schemas = spec.RootElement.GetProperty("components").GetProperty("schemas").Clone();
            foreach (var variant in _schemas.GetProperty("ProjectEditDtoInput").GetProperty("oneOf").EnumerateArray())
            {
                var command = _schemas.GetProperty(SchemaName(variant.GetProperty("$ref")));
                var type = command.GetProperty("properties").GetProperty("type").GetProperty("const").GetString()!;
                Commands.Add(type, command);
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
