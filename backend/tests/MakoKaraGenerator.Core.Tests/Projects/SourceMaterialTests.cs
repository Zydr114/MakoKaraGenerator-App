using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Validation;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Core.Tests.Projects;

public sealed class SourceMaterialTests
{
    private static readonly GradientSpec Gradient = GradientSpec.Create([new(0, new(255, 0, 0, 80)), new(1, new(0, 0, 255, 160))]);
    private static MaterialSpec.PackageMaterial Material(EffectPackageContents package, string parameters = "{\"amount\":0.12345678901234567}")
        => new(package.PackageId, package.Revision, "ink", EffectParameterOverrides.Parse(parameters));
    private static Project Source(EffectPackageContents package) => Project.Create("源材质", lyrics: LyricsDocument.Create([
        LyricLine.Create("line", "甲乙", tokens: [LyricToken.Create("a", "甲"), LyricToken.Create("b", "乙")]),
    ])) with { Effects = new([package], []), StyleOverride = LyricStyleOverride.FromStyle(LyricStyle.Default with { UnsungFill = new() { Material = Material(package) } }) };

    [Fact]
    public void 未显示文本块也按节点行片段的稳定来源保留材质依赖()
    {
        var package = MixedEffectPackageFixture.Contents(pure: true);
        var material = Material(package);
        var project = Source(package) with { StyleOverride = null };
        var fill = new LyricStyleOverride { UnsungFill = OptionalValue.Set<FillSpecOverride?>(new()
            { Material = OptionalValue.Set<MaterialSpec?>(material) }) };
        var stroke = new LyricStyleOverride { UnsungStrokes = [StrokeSpec.Create(RgbaColor.White, 1),
            new() { WidthPx = 2, Material = material }] };
        SceneContainerDefinition node = new()
        {
            Id = "credit", StyleOverride = fill,
            TextBlock = new()
            {
                Enabled = false,
                Rows = [new() { Id = "cast", StyleOverride = stroke,
                    Spans = [new() { Id = "name", Text = "甲", StyleOverride = fill }] }],
            },
        };
        var tree = project.LyricPresentation;
        project = project with { LyricPresentation = tree with { Nodes = tree.Nodes.Add(node) } };
        SourceMaterialReference[] expected =
        [
            new("lyricPresentation.nodes.credit.styleOverride.unsung.fill", "fill", material),
            new("lyricPresentation.nodes.credit.textBlock.rows.cast.styleOverride.unsung.strokes.1.material", "stroke", material),
            new("lyricPresentation.nodes.credit.textBlock.rows.cast.spans.name.styleOverride.unsung.fill", "fill", material),
        ];
        Assert.Equal(expected, SourceMaterialCatalog.Collect(project).ToArray());
        Assert.Equal(expected, SourceMaterialCatalog.CollectForRuntime(project.StyleOverride, project.Lyrics,
            project.LyricPresentation, project.PresetApplications).ToArray());
        var localOnly = project with { LyricPresentation = tree with { Nodes = tree.Nodes.Add(node with { StyleOverride = null }) } };
        Assert.Equal("SourceMaterialPackageMissing", Assert.Throws<EffectPackageException>(() =>
            SourceMaterialCatalog.RequireResources(localOnly with { Effects = new([], []) })).Code);
    }

    [Fact]
    public void 文本块标识中的点和转义文本不会混淆来源()
    {
        var project = Source(MixedEffectPackageFixture.Contents(pure: true));
        var fill = project.StyleOverride;
        var tree = project.LyricPresentation;
        SceneContainerDefinition node = new()
        {
            Id = "credit",
            TextBlock = new()
            {
                Rows = [
                    new() { Id = "a", Spans = [new() { Id = "b", Text = "甲", StyleOverride = fill }] },
                    new() { Id = "a.spans.b", StyleOverride = fill },
                    new() { Id = "a%2Espans%2Eb", StyleOverride = fill },
                ],
            },
        };
        SceneContainerDefinition other = new() { Id = "credit.textBlock.rows.a.spans.b", StyleOverride = fill };
        var source = project with { StyleOverride = null,
            LyricPresentation = tree with { Nodes = [.. tree.Nodes, node, other] } };
        var references = SourceMaterialCatalog.Collect(source);
        Assert.Equal(4, references.Length);
        Assert.Distinct(references.Select(reference => reference.Path));
    }

    [Fact]
    public void 静态颜色只编辑真实首色标关闭渐变不恢复隐藏颜色()
    {
        var fill = new FillSpec { Color = new RgbaColor(0, 255, 0), Gradient = Gradient };
        Assert.Equal(Gradient.Stops[0].Color, fill.Color);
        var changed = fill with { Color = RgbaColor.White };
        Assert.Equal(RgbaColor.White, changed.Gradient!.Stops[0].Color);
        Assert.Equal(Gradient.Stops[1], changed.Gradient.Stops[1]);
        Assert.Equal(new MaterialSpec.Solid(RgbaColor.White), (changed with { Gradient = null }).Material);
        var stroke = new StrokeSpec { Color = null, Gradient = Gradient, WidthPx = 3 };
        Assert.Equal(new MaterialSpec.Solid(Gradient.Stops[0].Color), (stroke with { Gradient = null }).Material);
    }

    [Theory]
    [InlineData(LyricStyleProperty.UnsungFill)]
    public void 任一材质编辑地址整体复制包引用且恢复整项继承(LyricStyleProperty property)
    {
        var package = MixedEffectPackageFixture.Contents(); var project = Source(package);
        var applied = StyleBatchEditor.Apply(project, StyleTargetLevel.Token, [new(0, 0)], project.LyricStyle, [property]);
        var overlay = applied.Lyrics.Lines[0].Tokens[0].StyleOverride!;
        Assert.Equal(project.LyricStyle.UnsungFill.Material, overlay.UnsungFill.Value!.Material.Value);
        Assert.Single(TokenStyleSupport.SetProperties(overlay));
        Assert.True(TokenStyleSupport.HasDrawableOverride(overlay));
        var resolved = LyricStyleResolver.Resolve(lineOverride: new() { UnsungColor = RgbaColor.Black }, tokenOverride: overlay);
        Assert.Equal(project.LyricStyle.UnsungFill.Material, resolved.Style.UnsungFill.Material);
        Assert.Equal(LyricStyleSource.Token, resolved.Sources[LyricStyleProperty.UnsungFill]);
        var restored = StyleBatchEditor.Apply(applied, StyleTargetLevel.Token, [new(0, 0)], project.LyricStyle, [property], restoreInheritance: true);
        Assert.Null(restored.Lyrics.Lines[0].Tokens[0].StyleOverride);
    }

    [Fact]
    public void 包材质不伪造纯色且传统颜色渐变写入拒绝覆盖它()
    {
        var package = MixedEffectPackageFixture.Contents(); var fill = Source(package).LyricStyle.UnsungFill;
        Assert.Throws<EffectPackageException>(() => fill.Color);
        Assert.Throws<EffectPackageException>(() => fill with { Color = RgbaColor.White });
        Assert.Throws<EffectPackageException>(() => fill with { Gradient = null });
        Assert.Throws<ArgumentException>(() => new FillSpecOverride { Gradient = OptionalValue.Set<GradientSpec?>(null) });
        Assert.Equal(RgbaColor.White, (fill with { Material = new MaterialSpec.Solid(RgbaColor.White) }).Color);
    }

    [Fact]
    public void 源材质与描边几何独立往返且不保存第二份颜色()
    {
        using TemporaryDirectory directory = new(); var package = MixedEffectPackageFixture.Contents(); var project = Source(package);
        var stroke = new StrokeSpec { Material = Material(package), WidthPx = 4, Join = StrokeJoin.Bevel };
        project = project with { StyleOverride = LyricStyleOverride.FromStyle(project.LyricStyle with { SungFill = new() { Material = new MaterialSpec.Gradient(Gradient) }, Stroke = stroke }) };
        project = StyleBatchEditor.Apply(project, StyleTargetLevel.Token, [new(0, 0)], project.LyricStyle, [LyricStyleProperty.UnsungFill, LyricStyleProperty.UnsungStrokes]);
        var token = project.Lyrics.Lines[0].Tokens[0]; var line = project.Lyrics.Lines[0]; var branch = project.Lyrics.PrimaryBranch!;
        token = token with { StyleOverride = token.StyleOverride! with { UnsungStrokes = StrokeLayers.FromStroke(stroke with { WidthPx = 8 }) } };
        project = project with { Lyrics = project.Lyrics with { Branches = project.Lyrics.Branches.Replace(branch, branch with
            { Lines = branch.Lines.Replace(line, line with { Tokens = line.Tokens.Replace(line.Tokens[0], token) }) }) } };
        ProjectStore.Save(project, directory.Path); var loaded = ProjectStore.Load(directory.Path); Assert.NotNull(loaded.Project);
        Assert.Equal(project.LyricStyle, loaded.Project.LyricStyle);
        var resolved = LyricStyleResolver.Resolve(loaded.Project.LyricStyle, tokenOverride: loaded.Project.Lyrics.Lines[0].Tokens[0].StyleOverride).Style;
        Assert.Equal(stroke.Material, resolved.Stroke!.Material); Assert.Equal(8, resolved.Stroke.WidthPx);
        Assert.Equal(EffectParameterOverrides.Parse("{\"amount\":0.12345678901234567}"), ((MaterialSpec.PackageMaterial)resolved.UnsungFill.Material).Parameters);
        var root = JsonNode.Parse(File.ReadAllText(Path.Combine(directory.Path, "project.json")))!;
        Assert.Equal("packageMaterial", root["styleOverride"]!["unsung"]!["fill"]!["kind"]!.GetValue<string>());
        Assert.Null(root["styleOverride"]!["unsung"]!["fill"]!["color"]);
        Assert.Equal("gradient", root["styleOverride"]!["sung"]!["fill"]!["kind"]!.GetValue<string>());
        Assert.Null(root["styleOverride"]!["unsung"]!["strokes"]![0]!["color"]);
        Assert.Equal(4, root["styleOverride"]!["unsung"]!["strokes"]![0]!["widthPx"]!.GetValue<int>());
        Assert.Equal(Project.CurrentSchemaVersion, root["schemaVersion"]!.GetValue<int>());
        Assert.Equal(LyricsDocument.CurrentSchemaVersion, JsonNode.Parse(ProjectFileFixture.ReadLyrics(directory.Path))!["schemaVersion"]!.GetValue<int>());
    }

    [Fact]
    public void 两态各层包材质保留真实层号和参数并往返工程歌词及模板()
    {
        using TemporaryDirectory directory = new();
        var package = MixedEffectPackageFixture.Contents();
        var plain = StrokeSpec.Create(RgbaColor.White, 1);
        var a = new StrokeSpec { Material = Material(package), WidthPx = 2 };
        var b = new StrokeSpec { Material = Material(package, """{"amount":0.7}"""), WidthPx = 3, Join = StrokeJoin.Bevel };
        var style = LyricStyle.Default with
        {
            Unsung = LyricStyle.Default.Unsung with { Strokes = [plain, a, plain, b] },
            Sung = LyricStyle.Default.Sung with { Strokes = Followable.Set<StrokeLayers>([plain, b, a]) },
        };
        var project = Source(package) with { StyleOverride = LyricStyleOverride.FromStyle(style) };
        LyricStyleProperty[] properties = [LyricStyleProperty.UnsungStrokes, LyricStyleProperty.SungStrokes];
        project = StyleBatchEditor.Apply(project, StyleTargetLevel.Token, [new(0, 0)], style, properties);
        ProjectStore.Save(project, directory.Path);
        var copy = ProjectStore.Load(directory.Path).Project!;
        Assert.Equal(style, copy.LyricStyle);
        Assert.Equal(project.Lyrics.Lines[0].Tokens[0].StyleOverride, copy.Lyrics.Lines[0].Tokens[0].StyleOverride);
        var references = SourceMaterialCatalog.Collect(copy);
        Assert.Equal(8, references.Length);
        Assert.Equal(SourceMaterialCatalog.CollectForRuntime(copy.StyleOverride, copy.Lyrics, copy.LyricPresentation, copy.PresetApplications).ToArray(),
            references.ToArray());
        foreach (var path in new[] { "styleOverride", $"lyrics.branches.{copy.Lyrics.PrimaryBranch!.Id}.lines.line.tokens.a.styleOverride" })
        {
            Assert.Contains(new SourceMaterialReference(path + ".unsung.strokes.1.material", "stroke", Material(package)), references);
            Assert.Contains(new SourceMaterialReference(path + ".unsung.strokes.3.material", "stroke", (MaterialSpec.PackageMaterial)b.Material), references);
            Assert.Contains(new SourceMaterialReference(path + ".sung.strokes.1.material", "stroke", (MaterialSpec.PackageMaterial)b.Material), references);
            Assert.Contains(new SourceMaterialReference(path + ".sung.strokes.2.material", "stroke", Material(package)), references);
        }
        var scene = SourceMaterialCatalog.Collect(style, "appearance.custom", scene: true);
        Assert.Equal([false, false, true, true], scene.Select(SourceMaterialCatalog.IsSung));
        Assert.Equal("appearance.custom.pending.strokes.3.material", scene[1].Path);
        Assert.Equal("appearance.custom.elapsed.strokes.2.material", scene[3].Path);

        string library = StyleTemplateLibrary.ResolvePath(directory.Path);
        var template = StyleTemplate.Create("layers", "多层", StyleTemplateKind.Line, style, properties, packages: [package]);
        StyleTemplateLibrary.Save(library, [template]);
        var loaded = Assert.Single(StyleTemplateLibrary.Load(library).Templates);
        Assert.Equal(style, loaded.Style);
        Assert.Equal(package.Revision, Assert.Single(loaded.Packages).Revision);
    }

    [Fact]
    public void 仅外层引用也阻止注销和缺包保存且跟随不重复计入()
    {
        using TemporaryDirectory directory = new();
        var package = MixedEffectPackageFixture.Contents();
        var inner = StrokeSpec.Create(RgbaColor.White, 1);
        var outer = new StrokeSpec { WidthPx = 2, Material = Material(package) };
        var project = Source(package) with { StyleOverride = new() { UnsungStrokes = [inner, outer] } };
        var reference = Assert.Single(SourceMaterialCatalog.Collect(project));
        Assert.Equal("styleOverride.unsung.strokes.1.material", reference.Path);
        Assert.Equal("EffectPackageInUse", Assert.Throws<EffectPackageException>(() =>
            ProjectEffectsEditor.Unregister(project, package.PackageId, package.Revision)).Code);
        var missing = project with { Effects = ProjectEffects.Empty };
        Assert.Equal(reference.Path, Assert.Throws<EffectPackageException>(() => ProjectStore.Save(missing, directory.Path)).Path);
        var invalid = outer with { Material = Material(package, """{"amount":"bad"}""") };
        var changed = project with { StyleOverride = new() { UnsungStrokes = [inner, invalid] } };
        Assert.NotEqual(ProjectEffectInputs.Fingerprint(project), ProjectEffectInputs.Fingerprint(changed));
        Assert.Contains(ProjectValidator.Validate(changed, ValidationContext.Export).Issues,
            issue => issue.Code == DiagnosticCode.InvalidEffectInstance && issue.Location!.StartsWith(reference.Path, StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("legacy")]
    [InlineData("mixed")]
    [InlineData("null")]
    [InlineData("missing")]
    [InlineData("shortColor")]
    [InlineData("unknown")]
    [InlineData("duplicate")]
    [InlineData("incompleteGradient")]
    [InlineData("nullGradientKind")]
    [InlineData("numericGradientKind")]
    [InlineData("unsortedGradient")]
    public void 非法材质判别对象取消读取不产生纯色替代(string fault)
    {
        using TemporaryDirectory directory = new(); ProjectStore.Save(Project.Create("严格", styleOverride: new() { UnsungColor = RgbaColor.White }), directory.Path);
        string path = Path.Combine(directory.Path, "project.json"); var root = JsonNode.Parse(File.ReadAllText(path))!;
        root["styleOverride"]!["unsung"]!["fill"] = fault switch
        {
            "legacy" => JsonNode.Parse("{\"color\":\"#FFFFFFFF\",\"gradient\":null}"),
            "mixed" => JsonNode.Parse("{\"kind\":\"solid\",\"color\":\"#FFFFFFFF\",\"packageId\":\"x\"}"),
            "null" => null, "missing" => new JsonObject(),
            "shortColor" => JsonNode.Parse("{\"kind\":\"solid\",\"color\":\"#FFFFFF\"}"),
            "unknown" => JsonNode.Parse("{\"kind\":\"glass\"}"),
            "incompleteGradient" => JsonNode.Parse("{\"kind\":\"gradient\",\"gradient\":{\"kind\":\"Linear\"}}"),
            _ => JsonNode.Parse("{\"kind\":\"solid\",\"color\":\"#FFFFFFFF\"}"),
        };
        if (fault is "nullGradientKind" or "numericGradientKind" or "unsortedGradient")
        {
            var fallback = MixedEffectPackageFixture.Gradient(); var gradient = fallback["gradient"]!;
            if (fault == "nullGradientKind") gradient["kind"] = null;
            if (fault == "numericGradientKind") gradient["kind"] = "0";
            if (fault == "unsortedGradient") gradient["stops"]![1]!["offset"] = -.1;
            root["styleOverride"]!["unsung"]!["fill"] = fallback;
        }
        string bytes = root.ToJsonString();
        if (fault == "duplicate") bytes = bytes.Replace("\"kind\":\"solid\"", "\"kind\":\"solid\",\"kind\":\"solid\"", StringComparison.Ordinal);
        File.WriteAllText(path, bytes); var loaded = ProjectStore.Load(directory.Path);
        Assert.Null(loaded.Project); Assert.True(loaded.Report.HasErrors); Assert.Equal(bytes, File.ReadAllText(path));
    }

    [Fact]
    public void 缺失材质修订拒绝保存并保护旧入口()
    {
        using TemporaryDirectory directory = new(); ProjectStore.Save(Project.Create("旧"), directory.Path);
        string path = Path.Combine(directory.Path, "project.json"); var bytes = File.ReadAllBytes(path);
        var project = Source(MixedEffectPackageFixture.Contents()) with { Effects = ProjectEffects.Empty };
        Assert.Equal("SourceMaterialPackageMissing", Assert.Throws<EffectPackageException>(() => ProjectStore.Save(project, directory.Path)).Code);
        Assert.Equal(bytes, File.ReadAllBytes(path));
    }

    [Fact]
    public void 非法参数草稿保留真实引用并报告语义错误而不丢失资源()
    {
        using TemporaryDirectory directory = new(); var package = MixedEffectPackageFixture.Contents(); var project = Source(package);
        project = project with { StyleOverride = LyricStyleOverride.FromStyle(project.LyricStyle with { UnsungFill = new() { Material = Material(package, "{\"amount\":\"bad\"}") } }) };
        ProjectStore.Save(project, directory.Path); var loaded = ProjectStore.Load(directory.Path); Assert.NotNull(loaded.Project);
        Assert.Equal(project.LyricStyle, loaded.Project.LyricStyle);
        Assert.Contains(loaded.Report.Issues, issue => issue.Code == DiagnosticCode.InvalidEffectInstance && issue.Location!.StartsWith("styleOverride.unsung.fill", StringComparison.Ordinal));
        Assert.True(ProjectValidator.Validate(loaded.Project, ValidationContext.Export).HasErrors);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 模板拒绝错误导出或区域工程则保留诊断供修复(bool wrongRegion)
    {
        var package = MixedEffectPackageFixture.Contents(manifestChange: manifest =>
        {
            if (wrongRegion) manifest["exports"]!.AsArray().Single(e => e!["kind"]!.GetValue<string>() == "material")!["regions"] = new JsonArray("stroke");
        });
        var material = wrongRegion ? Material(package) : new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "tint");
        var style = LyricStyle.Default with { UnsungFill = new() { Material = material } };
        Assert.Throws<EffectPackageException>(() => StyleTemplate.Create("bad", "坏引用", StyleTemplateKind.Line, style, [LyricStyleProperty.FontSizePx], packages: [package]));
        var project = Source(package) with { StyleOverride = LyricStyleOverride.FromStyle(style) };
        Assert.Contains(ProjectValidator.Validate(project, ValidationContext.Open).Issues, issue => issue.Code == DiagnosticCode.InvalidEffectInstance
            && issue.Location!.StartsWith("styleOverride.unsung.fill", StringComparison.Ordinal));
    }

    [Fact]
    public void 源材质参数身份和包注销同时考虑不可见元素与程序及单条前奏外观()
    {
        var package = MixedEffectPackageFixture.Contents(); var project = LeadInTests.Create(); var branch = project.Lyrics.PrimaryBranch!;
        var line = branch.Lines[0]; var token = line.Tokens[0]; var material = Material(package);
        var overlay = new LyricStyleOverride { UnsungFill = new FillSpecOverride { Material = material } };
        project = project with { Effects = new([package], []), Lyrics = project.Lyrics with { Branches = project.Lyrics.Branches.Replace(branch,
            branch with { StyleOverride = overlay, Lines = branch.Lines.Replace(line, line with { StyleOverride = overlay,
                Tokens = line.Tokens.Replace(token, token with { StyleOverride = overlay }) }) }) } };
        var program = project.LyricPresentation.Programs[0];
        var custom = LeadInStyleSpec.Default with { Appearance = new()
        {
            Mode = LeadInAppearanceMode.Custom,
            Custom = SceneTextAppearance.Default with { PendingFill = new() { Material = material } },
        } };
        Assert.True(LeadInEditor.TrySetProgramLeadInStyle(project, program.Id, custom, out project, out var report), report.ToSummary());
        Assert.True(LeadInEditor.TrySetLeadIn(project, program.Id, new()
        {
            Id = "cue", TargetLineId = line.Id, Enabled = false, StyleOverride = custom,
        }, out project, out report), report.ToSummary());
        Assert.Contains(SourceMaterialCatalog.Collect(project), r => r.Path == $"lyricPresentation.programs.{program.Id}.leadInStyle.appearance.custom.pending.fill");
        Assert.Contains(SourceMaterialCatalog.Collect(project), r => r.Path == $"lyricPresentation.programs.{program.Id}.leadIns.cue.styleOverride.appearance.custom.pending.fill");
        Assert.Equal(5, SourceMaterialCatalog.Collect(project).Length); SourceMaterialCatalog.RequireResources(project);
        Assert.All(SourceMaterialCatalog.Collect(project), r => SourceMaterialCatalog.Validate(r, EffectPackageDefinition.Read(package)));
        Assert.NotNull(ProjectEffectInputs.Fingerprint(project));
        Assert.Equal("EffectPackageInUse", Assert.Throws<EffectPackageException>(() => ProjectEffectsEditor.Unregister(project, package.PackageId, package.Revision)).Code);
        Assert.NotEqual(ProjectEffectInputs.Fingerprint(project), ProjectEffectInputs.Fingerprint(Source(package)));
    }

    [Fact]
    public void 仅材质模板带完整闭包且库写入新目录保留旧版()
    {
        using TemporaryDirectory directory = new(); string old = Path.Combine(directory.Path, "templates-v4", "index.json");
        Directory.CreateDirectory(Path.GetDirectoryName(old)!); File.WriteAllText(old, "旧库");
        var package = MixedEffectPackageFixture.Contents(); var style = Source(package).LyricStyle;
        Assert.Throws<ArgumentException>(() => StyleTemplate.Create("own", "材质", StyleTemplateKind.Token, style, [LyricStyleProperty.UnsungFill]));
        var template = StyleTemplate.Create("own", "材质", StyleTemplateKind.Token, style, [LyricStyleProperty.UnsungFill], packages: [package]);
        string path = StyleTemplateLibrary.ResolvePath(directory.Path); Assert.Contains(StyleTemplateLibrary.DirectoryName, path, StringComparison.Ordinal);
        Assert.True(StyleTemplateLibrary.Load(path).LegacyLibraryRetained);
        StyleTemplateLibrary.Save(path, [template]); var loaded = StyleTemplateLibrary.Load(path); Assert.Empty(loaded.Issues);
        Assert.Equal(style, Assert.Single(loaded.Templates).Style); Assert.Equal(package.Revision, loaded.Templates[0].Packages[0].Revision);
        Assert.Equal("旧库", File.ReadAllText(old));
        Assert.True(StyleTemplateApplicator.TryPreview(Project.Create("套用", lyrics: LyricsDocument.Create([LyricLine.Create("l", "甲", tokens: [LyricToken.Create("t", "甲")])])),
            loaded.Templates[0], "l", "t", false, out var applied, out var reason), reason);
        Assert.Equal(package.Revision, Assert.Single(applied.Result.Effects.Packages).Revision);
        Assert.Equal(expected: style.UnsungFill.Material, actual: applied.Result.Lyrics.Lines[0].Tokens[0].StyleOverride!.UnsungFill.Value!.Material.Value);
    }
}
