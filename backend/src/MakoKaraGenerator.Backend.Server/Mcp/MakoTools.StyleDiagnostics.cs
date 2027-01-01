using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class McpGrant
{
    // Accessed only by the grant's single writer. Never re-read a different project version on retry.
    private readonly Dictionary<string, (DateTimeOffset Expires, byte[] Bytes)> _styleReceipts = new(StringComparer.Ordinal);

    public async Task<byte[]> StyleReceipt(RequestMetadataDto metadata, DateTimeOffset now, Func<Task<byte[]>> read)
    {
        string id = metadata.RequestId!;
        if (_styleReceipts.TryGetValue(id, out var cached)) return cached.Bytes;
        foreach (string expired in _styleReceipts.Where(pair => pair.Value.Expires <= now).Select(pair => pair.Key).ToArray())
            _styleReceipts.Remove(expired);
        byte[] bytes = await read().ConfigureAwait(false);
        _styleReceipts.Add(id, (metadata.ValidUntilUtc!.Value, bytes));
        return bytes;
    }
}

internal sealed partial class MakoTools
{
    private const int MaxStyleTargets = 8;
    private const int MaxNestedChecks = 2;
    private const int MaxStyleBytes = 16 * 1024;
    private const string StyleHint = "检查直接目标静态样式，另抽查最多两个下级模板目标（atApplicationId），不覆盖全部歌词。用 mako_project_read 的 resolvedStyle 核对实际行和属性来源，snapshot 核对模板。shadowed 表示被覆盖，sameValue 表示同值但来源已变。先核对手调意图，勿自动清除。";

    // Use the same pinned snapshots and the same resolver as the GUI, including edits later in this batch.
    // A newer GUI edit or a failed read must not turn an already committed edit into a failed write.
    private async Task<byte[]> StyleDiagnostics(McpGrant grant, string revision, string[] ids, Func<bool> canWrite)
    {
        byte[] Unavailable(string reason) => JsonSerializer.SerializeToUtf8Bytes(new
        {
            projectRevision = revision, status = "unavailable", reason,
            hint = "命令已提交，静态样式未核验。先用 mako_status 确认当前修订，再用 mako_project_read 的 applications、snapshot 和 resolvedStyle 核对。",
        }, Wire);

        try
        {
            if (!canWrite()) return Unavailable("authorizationChanged");
            var read = await projects.ReadPresetApplicationsAsync(grant.Owner, grant.Project, revision).ConfigureAwait(false);
            if (read.Error is { } error) return Unavailable(error.Code.ToString());
            var targets = new List<object>();
            var nested = new List<object>();
            var properties = new List<StyleProperty>();
            bool truncated = ids.Length > MaxStyleTargets;
            Task<BackendOperationResult<ProjectResolvedStyleResponse>> Resolve(ProjectPresetApplicationTargetDto target)
                => projects.ReadResolvedStyleAsync(grant.Owner, grant.Project, revision, target.BranchId,
                    target.LineId, target.TokenId, target.ClipIds?.Single(), target.NodeId,
                    target.Kind switch { "line" or "token" => null, "clips" => "clip", _ => target.Kind });
            foreach (string applicationId in ids.Take(MaxStyleTargets))
            {
                var app = read.Response!.Applications.FirstOrDefault(a => a.ApplicationId == applicationId);
                if (app is not { TargetValid: true, Enabled: true })
                {
                    targets.Add(new { applicationId, status = app is null ? "removed" : !app.Enabled ? "disabled" : "invalidTarget" });
                    continue;
                }
                var target = app.Target;
                if (app.Snapshot.Properties.Length == 0)
                {
                    targets.Add(new { applicationId, target, status = "noStyleProperties" });
                    continue;
                }

                if (!canWrite()) return Unavailable("authorizationChanged");
                var snapshot = await projects.ReadPresetApplicationSnapshotAsync(grant.Owner, grant.Project, revision,
                    applicationId).ConfigureAwait(false);
                if (snapshot.Error is { } missing) return Unavailable(missing.Code.ToString());
                if (!canWrite()) return Unavailable("authorizationChanged");
                var resolved = await Resolve(target).ConfigureAwait(false);
                if (resolved.Error is { } failed) return Unavailable(failed.Code.ToString());

                var current = resolved.Response!;
                var values = InspectStyle(app, snapshot.Response!.Definition.Style, current).ToArray();
                properties.AddRange(values);
                targets.Add(new
                {
                    applicationId, target, status = "checked", propertyCount = values.Length,
                    shadowedCount = values.Count(v => v.Status == "shadowed"),
                    sameValueCount = values.Count(v => v.Status == "sameValue"),
                    evaluationDiagnosticCount = current.EvaluationDiagnostics.Length,
                });

                // Walk only known template bindings, never every line. A lower preset might itself be
                // covered by a manual edit, so only report the actual winner returned by the resolver.
                if (target.Kind is not ("project" or "branch" or "line")) continue;
                foreach (var child in read.Response.Applications.Where(other => MoreSpecific(target, other)))
                {
                    if (nested.Count >= MaxNestedChecks) { truncated = true; break; }
                    if (!canWrite()) return Unavailable("authorizationChanged");
                    var lower = await Resolve(child.Target).ConfigureAwait(false);
                    if (lower.Error is { } failedRead)
                    {
                        nested.Add(new { applicationId, atApplicationId = child.ApplicationId, status = "unavailable", failedRead.Code });
                        continue;
                    }
                    var masked = InspectStyle(app, snapshot.Response.Definition.Style, lower.Response!)
                        .Where(value => value.Status is "sameValue" or "shadowed" &&
                            !values.Any(parent => parent.Property == value.Property && parent.SourcePath == value.SourcePath))
                        .Select(value => value with { AtApplicationId = child.ApplicationId }).ToArray();
                    properties.AddRange(masked);
                    nested.Add(new
                    {
                        applicationId, atApplicationId = child.ApplicationId, child.Target, status = "checked",
                        shadowedCount = masked.Count(v => v.Status == "shadowed"),
                        sameValueCount = masked.Count(v => v.Status == "sameValue"),
                    });
                }
            }

            if (!canWrite()) return Unavailable("authorizationChanged");
            // Reserve space for summaries. Emit mismatches before large materials or unchanged properties.
            int remaining = MaxStyleBytes - 1536 - JsonSerializer.SerializeToUtf8Bytes(new { targets, nested }, Wire).Length;
            var details = new List<JsonElement>();
            foreach (var value in properties.OrderBy(v => v.Status switch { "shadowed" => 0, "applied" => 2, _ => 1 }))
            {
                byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(value, Wire);
                if (bytes.Length > 1536)
                {
                    bytes = JsonSerializer.SerializeToUtf8Bytes(new
                    {
                        value.ApplicationId, value.AtApplicationId, value.Property, value.Status, value.SourcePath, valuesOmitted = true,
                    }, Wire);
                    truncated = true;
                }
                if (bytes.Length + 1 > remaining) { truncated = true; continue; }
                remaining -= bytes.Length + 1;
                details.Add(JsonSerializer.Deserialize<JsonElement>(bytes));
            }
            var payload = JsonSerializer.SerializeToUtf8Bytes(new
            {
                projectRevision = revision, status = "checked", resolution = "staticPresetHierarchy", finalPixelAppearance = false,
                applicationCount = ids.Length, targets, nested, properties = details, truncated, hint = StyleHint,
            }, Wire);
            return payload.Length <= MaxStyleBytes ? payload : Unavailable("sizeLimit");
        }
        catch (Exception error) when (error is not OutOfMemoryException)
        {
            return Unavailable("readFailed");
        }
    }

    private static bool MoreSpecific(ProjectPresetApplicationTargetDto parent, ProjectPresetApplicationDto other) =>
        other is { Enabled: true, TargetValid: true, Snapshot.Properties.Length: > 0 } && parent.Kind switch
        {
            "project" => other.Target.Kind is "branch" or "line" or "token" or "clips",
            "branch" => other.Target.BranchId == parent.BranchId && other.Target.Kind is "line" or "token" or "clips",
            "line" => other.Target.LineId == parent.LineId && other.Target.Kind == "token",
            _ => false,
        };

    private sealed record StyleProperty(string ApplicationId, string Property, string Status, string SourcePath,
        JsonElement TemplateValue, JsonElement EffectiveValue, string? AtApplicationId = null);

    private IEnumerable<StyleProperty> InspectStyle(ProjectPresetApplicationDto app, CanonicalStyleDto snapshot,
        ProjectResolvedStyleResponse resolved)
    {
        var template = JsonSerializer.SerializeToElement(snapshot, Wire);
        var definition = JsonSerializer.SerializeToElement(resolved.Definition, Wire);
        var effective = JsonSerializer.SerializeToElement(resolved.Style, Wire);
        string expected = "presetApplications." + app.ApplicationId + ".snapshot.style";
        var sources = resolved.Sources.ToDictionary(p => p.Property, p => p.SourcePath, StringComparer.Ordinal);
        var selected = app.Snapshot.Properties.ToHashSet(StringComparer.Ordinal);
        foreach (var (property, source) in sources)
        {
            // A whole shadow/glow/highlight can be partially overridden. Report its components
            // individually in that case so a surviving parent source never hides a conflict.
            int dot = property.LastIndexOf('.');
            bool component = dot >= 0 && selected.Contains(property[..dot]);
            if (!selected.Contains(property) && !component) continue;
            if (component && sources[property[..dot]] == source && !selected.Contains(property)) continue;
            var wanted = StyleValue(template, property);
            var actual = StyleValue(effective, property);
            string status = source == "default" ? "notApplied" :
                source != expected ? JsonElement.DeepEquals(wanted, StyleValue(definition, property)) ? "sameValue" : "shadowed" :
                sources.Any(item => item.Value != expected && item.Key.StartsWith(property + ".", StringComparison.Ordinal))
                    ? "partial" : "applied";
            yield return new(app.ApplicationId, property, status, source, wanted, actual);
        }
    }

    private static JsonElement StyleValue(JsonElement style, string property)
    {
        foreach (var name in property.Split('.'))
        {
            // Sung effect components use {kind: "set", value: ...} or {kind: "follow"}.
            if (style.ValueKind == JsonValueKind.Object && style.TryGetProperty("kind", out var kind))
            {
                if (kind.ValueEquals("follow")) return style;
                if (kind.ValueEquals("set")) style = style.GetProperty("value");
            }
            if (style.ValueKind == JsonValueKind.Null) return style;
            style = style.GetProperty(name);
        }
        return style;
    }
}
