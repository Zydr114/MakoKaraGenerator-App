using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>源对象真实路径、绑定区域与固定包材质；没有伪造的脚本实例身份。</summary>
public sealed record SourceMaterialReference(string Path, string Region, MaterialSpec.PackageMaterial Material);

/// <summary>唯一的源材质引用目录；包含暂不可见对象及全部存储覆盖。</summary>
public static class SourceMaterialCatalog
{
    /// <summary>收集完整工程所有固定包材质引用，不按播放或可见性删减。</summary>
    public static ImmutableArray<SourceMaterialReference> Collect(Project project)
    {
        ArgumentNullException.ThrowIfNull(project);
        return Collect(project.StyleOverride, project.Lyrics, project.LyricPresentation, project.PresetApplications);
    }

    /// <summary>供固定工程快照使用的完整源目录入口。</summary>
    public static ImmutableArray<SourceMaterialReference> Collect(LyricStyleOverride? styleOverride, LyricsDocument lyrics, LyricPresentationDefinition presentation,
        PresetApplications? applications = null)
        => CollectCore(styleOverride, lyrics, presentation, applications, skipMissingTargets: false);

    /// <summary>收集运行材质；只跳过顶层应用对象已失效的固定预设，其余不可见对象与存储覆盖仍完整保留。</summary>
    public static ImmutableArray<SourceMaterialReference> CollectForRuntime(LyricStyleOverride? styleOverride, LyricsDocument lyrics,
        LyricPresentationDefinition presentation, PresetApplications applications)
        => CollectCore(styleOverride, lyrics, presentation, applications, skipMissingTargets: true);

    private static ImmutableArray<SourceMaterialReference> CollectCore(LyricStyleOverride? styleOverride, LyricsDocument lyrics,
        LyricPresentationDefinition presentation, PresetApplications? applications, bool skipMissingTargets)
    {
        ArgumentNullException.ThrowIfNull(lyrics); ArgumentNullException.ThrowIfNull(presentation);
        List<SourceMaterialReference> values = [];
        Add(styleOverride, "styleOverride");
        foreach (var branch in lyrics.Branches)
        {
            string? branchPath = null;
            if (branch.StyleOverride is not null)
            {
                branchPath ??= "lyrics.branches." + branch.Id;
                Add(branch.StyleOverride, branchPath + ".styleOverride");
            }
            foreach (var line in branch.Lines)
            {
                string? linePath = null;
                if (line.StyleOverride is not null)
                {
                    branchPath ??= "lyrics.branches." + branch.Id;
                    linePath = branchPath + ".lines." + line.Id;
                    Add(line.StyleOverride, linePath + ".styleOverride");
                }
                foreach (var token in line.Tokens)
                {
                    if (token.StyleOverride is null) continue;
                    branchPath ??= "lyrics.branches." + branch.Id;
                    linePath ??= branchPath + ".lines." + line.Id;
                    Add(token.StyleOverride, linePath + ".tokens." + token.Id + ".styleOverride");
                }
            }
        }
        foreach (var node in presentation.Nodes)
        {
            if (node.StyleOverride is not null)
                Add(node.StyleOverride, NodeStylePath(node.Id));
            if (node.TextBlock is not { } block) continue;
            // 收集存储内容，包括未启用、空字段隐藏或当前被片段覆写的行。
            foreach (var row in block.Rows)
            {
                if (row.StyleOverride is not null) Add(row.StyleOverride, TextBlockStylePath(node.Id, row));
                foreach (var span in row.Spans)
                    if (span.StyleOverride is not null) Add(span.StyleOverride, TextBlockStylePath(node.Id, row, span));
            }
        }
        foreach (var program in presentation.Programs)
        {
            string? path = null;
            foreach (var clip in program.Clips)
                if (clip.StyleOverride is not null)
                {
                    path ??= "lyricPresentation.programs." + program.Id;
                    Add(clip.StyleOverride, $"{path}.clips.{clip.Id}.styleOverride");
                }
            if (program.LeadInStyle?.Appearance?.Custom is { } appearance)
            {
                path ??= "lyricPresentation.programs." + program.Id;
                values.AddRange(Collect(appearance.ToLyricStyle(), path + ".leadInStyle.appearance.custom", scene: true));
            }
            foreach (var cue in program.LeadIns)
                if (cue.StyleOverride?.Appearance?.Custom is { } custom)
                {
                    path ??= "lyricPresentation.programs." + program.Id;
                    values.AddRange(Collect(custom.ToLyricStyle(), path + ".leadIns." + cue.Id + ".styleOverride.appearance.custom", scene: true));
                }
        }
        if (applications is not null)
            foreach (var application in applications.Items)
                if (!skipMissingTargets || PresetApplicationTargets.Exists(lyrics, presentation, application.Target))
                    values.AddRange(Collect(application.Snapshot.Style, "presetApplications." + application.Id + ".snapshot.style"));
        return [.. values];
        void Add(LyricStyleOverride? overlay, string path)
        {
            if (overlay is null) return;
            AddMaterial(overlay.Unsung?.Fill.Value?.Material.Value, path + Suffix(false, false, FillMember), "fill");
            AddMaterial(overlay.Sung?.Fill.Value?.Material.Value, path + Suffix(true, false, FillMember), "fill");
            AddStrokes(values, overlay.Unsung?.Strokes, path, sung: false, scene: false);
            if (overlay.Sung?.Strokes is { IsSet: true, Value.FollowsUnsung: false } sung)
                AddStrokes(values, sung.Value.Value, path, sung: true, scene: false);
        }
        void AddMaterial(MaterialSpec? material, string path, string region)
        { if (material is MaterialSpec.PackageMaterial package) values.Add(new(path, region, package)); }
    }

    /// <summary>模板完整样式的固定材质引用，包括未勾选的存储属性。</summary>
    /// <param name="style">完整样式。</param>
    /// <param name="path">样式所在路径。</param>
    /// <param name="scene">是否文字标记外观（两态名为 pending／elapsed）。</param>
    /// <returns>包材质引用：两态填充与两态各层描边（已唱描边跟随时不重复列出）。</returns>
    public static ImmutableArray<SourceMaterialReference> Collect(LyricStyle style, string path = "style", bool scene = false)
    {
        ArgumentNullException.ThrowIfNull(style); List<SourceMaterialReference> values = [];
        Add(style.Unsung.Fill.Material, path + Suffix(false, scene, FillMember), "fill");
        Add(style.Sung.Fill.Material, path + Suffix(true, scene, FillMember), "fill");
        AddStrokes(values, style.Unsung.Strokes, path, sung: false, scene);
        AddStrokes(values, style.Sung.Strokes.Value, path, sung: true, scene);
        return [.. values];
        void Add(MaterialSpec? material, string location, string region)
        { if (material is MaterialSpec.PackageMaterial package) values.Add(new(location, region, package)); }
    }

    // 节点、行与片段的标识可含点和百分号。逐段转义可区分行 "a.spans.b" 和行 "a" 的片段 "b"。
    private static string Segment(string id) => id.Replace("%", "%25", StringComparison.Ordinal)
        .Replace(".", "%2E", StringComparison.Ordinal);

    internal static string NodeStylePath(string nodeId) => $"lyricPresentation.nodes.{Segment(nodeId)}.styleOverride";

    internal static string TextBlockStylePath(string nodeId, TextBlockRow row, TextBlockSpan? span = null)
    {
        string path = $"lyricPresentation.nodes.{Segment(nodeId)}.textBlock.rows.{Segment(row.Id)}";
        return span is null ? path + ".styleOverride" : $"{path}.spans.{Segment(span.Id)}.styleOverride";
    }

    internal const string FillMember = "fill";
    internal static string StrokeMember(int index) => FormattableString.Invariant($"strokes.{index}.material");

    private static void AddStrokes(List<SourceMaterialReference> values, StrokeLayers? layers, string path, bool sung, bool scene)
    {
        if (layers is null) return;
        for (int index = 0; index < layers.Count; index++)
            if (layers[index].Material is MaterialSpec.PackageMaterial package)
                values.Add(new(path + Suffix(sung, scene, StrokeMember(index)), "stroke", package));
    }

    /// <summary>材质引用路径的后缀，如 <c>.sung.strokes.0.material</c>；文字标记的两态名为 pending／elapsed。</summary>
    internal static string Suffix(bool sung, bool scene, string member)
        => "." + (scene ? sung ? "elapsed" : "pending" : sung ? "sung" : "unsung") + "." + member;

    private static readonly string[] StrokeSuffixes = [.. Enumerable.Range(0, StrokeLayers.MaxCount).Select(i => "." + StrokeMember(i))];

    /// <summary>源引用在描边表中的真实零基层号。非描边路径返回 -1。</summary>
    public static int StrokeIndex(SourceMaterialReference reference)
    {
        ArgumentNullException.ThrowIfNull(reference);
        for (int index = 0; index < StrokeSuffixes.Length; index++)
            if (reference.Path.EndsWith(StrokeSuffixes[index], StringComparison.Ordinal)) return index;
        return -1;
    }

    private static readonly string[] SungSuffixes =
        [Suffix(true, false, FillMember), Suffix(true, true, FillMember),
            .. Enumerable.Range(0, StrokeLayers.MaxCount).SelectMany(index =>
                new[] { Suffix(true, false, StrokeMember(index)), Suffix(true, true, StrokeMember(index)) })];

    /// <summary>引用是否属于已唱一态（文字标记为已过一态）。</summary>
    /// <param name="reference">源材质引用。</param>
    /// <returns>已唱／已过返回 <see langword="true"/>。</returns>
    public static bool IsSung(SourceMaterialReference reference)
    {
        ArgumentNullException.ThrowIfNull(reference);
        return SungSuffixes.Any(suffix => reference.Path.EndsWith(suffix, StringComparison.Ordinal));
    }

    /// <summary>缺失完整修订不能保存或打开；参数草稿由语义校验保留。</summary>
    public static void RequireResources(Project project)
    {
        foreach (var reference in Collect(project))
        {
            if (!project.Effects.Packages.Any(p => p.PackageId == reference.Material.PackageId && p.Revision == reference.Material.Revision))
                throw new EffectPackageException("SourceMaterialPackageMissing", reference.Path, "源材质缺少完整固定包修订。");
        }
    }

    /// <summary>统一验证真实材质导出、区域及完整参数，不代替实际native编译门禁。</summary>
    public static void Validate(SourceMaterialReference reference, EffectPackageDefinition definition)
    {
        ValidateExport(reference, definition.GetExport(reference.Material.ExportId));
        _ = definition.ResolveParameters(reference.Material.ExportId, reference.Material.Parameters.Encode());
    }

    internal static void ValidateExport(SourceMaterialReference reference, EffectExportDefinition export)
    {
        if (export is not EffectMaterialDefinition material)
            throw new EffectPackageException("SourceMaterialExportInvalid", reference.Path, "源材质引用必须指向材质导出。");
        if (!material.Regions.Contains(reference.Region, StringComparer.Ordinal))
            throw new EffectPackageException("SourceMaterialRegionUnsupported", reference.Path, "材质导出不支持该源绑定区域。");
    }

}
