using System.Buffers.Binary;
using System.ComponentModel;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    private CallToolResult StaleProject() => Failure(new(BackendErrorCode.RevisionConflict,
        "工程已经改变，请用 mako_status 核对当前修订。", "expectedRevision"));

    private Task<CallToolResult> ReadStyleTarget(McpGrant grant, string revision, string? kind, string? branch,
        string? line, string? token, string? node, string? clip, CancellationToken ct)
    {
        // Match the exact selectors accepted by the GUI style endpoint. A typo must not fall back to project scope.
        StyleTargetDto? target = (kind, branch, line, token, node, clip) switch
        {
            ("project", null, null, null, null, null) => new ProjectStyleTargetDto(),
            ("branch", { Length: > 0 } b, null, null, null, null) => new BranchStyleTargetDto(b),
            ("node", null, null, null, { Length: > 0 } n, null) => new NodeStyleTargetDto(n),
            ("clip", { Length: > 0 } b, null, null, null, { Length: > 0 } c) => new ClipStyleTargetDto(b, c),
            (null or "line", { Length: > 0 } b, { Length: > 0 } l, null, null, null) => new LineStyleTargetDto(b, l),
            (null or "token", { Length: > 0 } b, { Length: > 0 } l, { Length: > 0 } t, null, null) => new TokenStyleTargetDto(b, l, t),
            _ => null,
        };
        return target is null ? Task.FromResult(Invalid("样式目标不匹配。工程可省略全部目标字段，分支用 branchId，行再加 lineId，字再加 tokenId。"))
            : Read(projects.ReadStyleAsync(grant.Owner, grant.Project, revision, target, ct));
    }

    private async Task<CallToolResult> ReadHistory(McpGrant grant, string revision, CancellationToken ct)
    {
        var history = await projects.ReadHistoryAsync(grant.Owner, grant.Project, ct).ConfigureAwait(false);
        if (history is null) return Unbound();
        return history.ProjectRevision == revision ? Output(history) : StaleProject();
    }

    private async Task<CallToolResult> ReadResources(McpGrant grant, string revision, int offset, int limit, CancellationToken ct)
    {
        var result = await projects.ReadProjectResourcesAsync(grant.Owner, grant.Project, revision, offset, limit, ct).ConfigureAwait(false);
        if (result.Error is { } error) return Failure(error);
        var page = result.Response!;
        // Resource identities and digests are useful. GUI-only handles and authenticated download URLs stay in the GUI.
        return Output(page with { Resources = [.. page.Resources.Select(r => r with { AssetId = null, ContentUrl = null })] });
    }

    private async Task<CallToolResult> ReadMeasurements(McpGrant grant, string revision, string? timeUs, int offset, int limit,
        CancellationToken ct)
    {
        if (offset < 0 || limit is < 1 or > 100) return Invalid("测量需要非负 offset，limit 为 1 至 100。");
        var input = new SceneMeasurementRequest(revision, timeUs is null ? "layout" : "time", timeUs,
            640, 360, "transparent", GeometryOnly: timeUs is not null);
        var result = await projects.MeasureSceneAsync(grant.Owner, grant.Project, input, ct).ConfigureAwait(false);
        if (result.Error is { } error) return Failure(error);
        var page = result.Response!;
        var m = page.Measurement;
        if (offset > m.Elements.Length) return Invalid("offset 超出测量元素总数。");
        // Use canvas coordinates, without transferring embedded PNG bytes as JSON.
        return Output(new { page.ProjectSessionId, page.ProjectRevision, m.Mode, m.TimeUs, m.SourceSha256,
            m.CanvasWidth, m.CanvasHeight, m.Width, m.Height, m.RenderBackend, m.FallbackDiagnostics,
            offset, total = m.Elements.Length, elements = m.Elements.Skip(offset).Take(limit) });
    }

    // Font catalog and waveform DTOs have no project revision. Bracket the read to reject an intervening edit.
    private async Task<CallToolResult> ReadMediaView(McpGrant grant, string revision, string view, string? family,
        string? waveformId, int level, int offset, int limit, CancellationToken ct)
    {
        if (limit is < 1 or > 256 || offset < 0) return Invalid("需要非负 offset，limit 为 1 至 256。");
        async Task<bool> Current() =>
            (await projects.ReadHistoryAsync(grant.Owner, grant.Project, ct).ConfigureAwait(false))?.ProjectRevision == revision;
        if (!await Current().ConfigureAwait(false)) return StaleProject();
        object value;
        if (view == "fonts")
        {
            if (family?.Length > 256) return Invalid("字体查询过长。");
            var catalog = await projects.ListFontsAsync(grant.Owner, ct).ConfigureAwait(false);
            if (catalog.Error is { } error) return Failure(error);
            var fonts = catalog.Response!;
            var families = string.IsNullOrWhiteSpace(family) ? fonts.Families :
                fonts.Families.Where(f => f.Contains(family, StringComparison.OrdinalIgnoreCase)).ToArray();
            if (offset > families.Length) return Invalid("offset 超出字体数量。");
            value = new { projectRevision = revision, fonts.Environment, offset, total = families.Length,
                families = families.Skip(offset).Take(limit) };
        }
        else if (view == "waveform")
        {
            var waveform = await projects.ReadWaveformAsync(grant.Owner, grant.Project, ct).ConfigureAwait(false);
            if (waveform.Error is { } error) return Failure(error);
            value = new { projectRevision = revision, waveform = waveform.Response };
        }
        else
        {
            if (string.IsNullOrWhiteSpace(waveformId) || level < 0) return Invalid("请先读取 waveform 并指定 waveformId 和 level。");
            var result = await projects.ReadWaveformWindowAsync(grant.Owner, grant.Project, waveformId, level, offset, limit, ct)
                .ConfigureAwait(false);
            if (result.Error is { } error) return Failure(error);
            var bytes = result.Response!.Bytes;
            var peaks = new float[bytes.Length / 8][];
            for (int i = 0; i < peaks.Length; i++)
                peaks[i] = [BinaryPrimitives.ReadSingleLittleEndian(bytes.Span[(i * 8)..]),
                    BinaryPrimitives.ReadSingleLittleEndian(bytes.Span[(i * 8 + 4)..])];
            value = new { projectRevision = revision, waveformId, level, offset, peaks };
        }
        return await Current().ConfigureAwait(false) ? Output(value) : StaleProject();
    }

    [McpServerTool(Name = "mako_evaluate", ReadOnly = true, OpenWorld = false)]
    [Description("只读检查。kind=font 用 text、family、fontSizePx、fontWeight、italic、fallbackFamilies 检查字形回退；kind=styleExpression 用 source、expectedResult（color 或 stops）和可选 scenarios 试算样式表达式。")]
    public async Task<CallToolResult> Evaluate(string bindingId, string expectedRevision, string kind, CancellationToken cancellationToken,
        string? text = null, string? family = null, float fontSizePx = 72, int fontWeight = 400, bool italic = false,
        string[]? fallbackFamilies = null, string? source = null, string? expectedResult = null, StyleColorDto[][]? scenarios = null)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (string.IsNullOrWhiteSpace(expectedRevision)) return Invalid("需要 expectedRevision。");
        if (kind == "font" && text is not null && source is null && expectedResult is null && scenarios is null)
            return await Read(projects.InspectFontAsync(grant.Owner, new(text, family, fontSizePx, fontWeight, italic,
                fallbackFamilies, grant.Project, expectedRevision), cancellationToken)).ConfigureAwait(false);
        if (kind != "styleExpression" || source is null || expectedResult is null || text is not null || family is not null || fallbackFamilies is not null)
            return Invalid("请检查 kind 和检查项参数。");
        if ((await projects.ReadHistoryAsync(grant.Owner, grant.Project, cancellationToken).ConfigureAwait(false))?.ProjectRevision != expectedRevision)
            return StaleProject();
        var result = ServerEndpoints.EvaluateStyleExpression(new(source, expectedResult, scenarios));
        return result.Error is { } error ? Failure(error) : Output(result.Response!);
    }
}
