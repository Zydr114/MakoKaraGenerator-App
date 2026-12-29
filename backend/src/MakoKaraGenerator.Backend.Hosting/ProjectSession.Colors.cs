using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSession
{
    internal Task<BackendOperationResult<ProjectColorsResponse>> ReadColorsAsync(
        string? expectedRevision, CancellationToken cancellationToken) =>
        ReadModelAsync(expectedRevision, () => BoundedReadModel(new ProjectColorsResponse(
            ProjectSessionId, RevisionText, CollectColors(Workspace.Project, cancellationToken))), cancellationToken, "style");

    // 只访问实际保存的稀疏属性，避免为每个字解析一次继承链或执行动态材质。
    private static ProjectColorDto[] CollectColors(Project project, CancellationToken cancellationToken)
    {
        ReadModelBudget budget = new();
        HashSet<RgbaColor> seen = [];
        List<ProjectColorDto> colors = [];
        void Add(RgbaColor color, string source)
        {
            if (!seen.Add(color)) return;
            budget.Item();
            budget.Text(source);
            colors.Add(new(StyleColor(color), source));
        }
        void Gradient(GradientSpec gradient, string source)
        {
            if (gradient.StopsExpression is not null) return;
            for (int i = 0; i < gradient.Stops.Length; i++)
                Add(gradient.Stops[i].Color, $"{source} · 色标 {i + 1}");
        }
        void Material(MaterialSpec? material, string source)
        {
            if (material is MaterialSpec.Solid solid) Add(solid.Color, source);
            if (material is MaterialSpec.Gradient gradient) Gradient(gradient.Value, source);
        }
        void Layer(string source, MaterialSpec? fill, StrokeLayers? strokes, ShadowSpecOverride? shadow, GlowSpecOverride? glow)
        {
            Material(fill, source + "填充");
            if (strokes is not null)
                for (int i = 0; i < strokes.Count; i++)
                    Material(strokes[i].Material, $"{source}描边 {i + 1}");
            if (shadow?.Gradient.Value is { } gradient) Gradient(gradient, source + "阴影");
            else if (shadow is { Color: { } shade, ColorExpression.Value: null }) Add(shade, source + "阴影");
            if (glow is { Color: { } light, ColorExpression.Value: null }) Add(light, source + "辉光");
        }
        void Style(LyricStyleOverride style, string source)
        {
            if (style.Unsung is { } u)
                Layer(source + " · 未唱", FillMaterial(u.Fill), u.Strokes, u.Shadow.Value, u.Glow.Value);
            if (style.Sung is { } s)
                Layer(source + " · 已唱", FillMaterial(s.Fill), s.Strokes.Value.Value, s.Shadow.Value.Value, s.Glow.Value.Value);
            if (style.Wipe?.Highlight.Value is { Color: { } color, ColorExpression.Value: null })
                Add(color, source + " · 扫字线高亮");
        }

        Add(project.Composition.BackgroundColor, "工程底色");
        Style(LyricStyleOverride.FromStyle(project.LyricStyle), "工程");
        foreach (var branch in project.Lyrics.Branches)
        {
            if (branch.StyleOverride is { } branchStyle) Style(branchStyle, branch.Name);
            for (int i = 0; i < branch.Lines.Length; i++)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var line = branch.Lines[i];
                if (line.StyleOverride is { } own) Style(own, $"{branch.Name} · 第 {i + 1} 句");
                for (int j = 0; j < line.Tokens.Length; j++)
                    if (line.Tokens[j].StyleOverride is { } token)
                        Style(token, $"{branch.Name} · 第 {i + 1} 句 · 第 {j + 1} 字");
            }
        }
        var tree = project.LyricPresentation;
        foreach (var node in tree.Nodes)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (node.StyleOverride is { } own) Style(own, $"节点 {node.Name ?? node.Id}");
            if (node.TextBlock is not { } block) continue;
            foreach (var row in block.Rows)
            {
                if (row.StyleOverride is { } rowStyle) Style(rowStyle, $"文本 {node.Id} · 行 {row.Id}");
                foreach (var span in row.Spans)
                    if (span.StyleOverride is { } spanStyle) Style(spanStyle, $"文本 {node.Id} · 行 {row.Id} · 片段 {span.Id}");
            }
        }
        foreach (var program in tree.Programs)
        {
            cancellationToken.ThrowIfCancellationRequested();
            foreach (var clip in program.Clips)
                if (clip.StyleOverride is { } own) Style(own, $"片段 {clip.Name ?? clip.Id}");
            if (program.LeadInStyle.Appearance.Custom is { } custom)
                Style(LyricStyleOverride.FromStyle(custom.ToLyricStyle()), $"前奏 {program.Id}");
            foreach (var cue in program.LeadIns)
                if (cue.StyleOverride?.Appearance.Custom is { } local)
                    Style(LyricStyleOverride.FromStyle(local.ToLyricStyle()), $"前奏 {cue.Id}");
        }
        foreach (var application in project.PresetApplications.Items)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!application.Enabled || !PresetApplicationTargets.Exists(project.Lyrics, tree, application.Target)) continue;
            var template = application.Snapshot;
            Style(StyleBatchEditor.CopyProperties(LyricStyleOverride.Empty, template.Style, template.Properties),
                $"模板 {template.Name} · {application.Id}");
        }
        return [.. colors];
    }
}
