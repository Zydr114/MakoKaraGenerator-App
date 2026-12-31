using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Core.Tests.Projects;

public sealed class PresetApplicationsTests
{
    private static Project Source()
    {
        var first = LyricLine.Create("l1", "甲乙", new(0, 2_000_000), TimingStatus.Confirmed, tokens:
            [LyricToken.Create("t1", "甲", new(0, 1_000_000), TimingStatus.Confirmed), LyricToken.Create("t2", "乙", new(1_000_000, 2_000_000), TimingStatus.Confirmed)]);
        var second = LyricLine.Create("l2", "丙", new(3_000_000, 4_000_000), TimingStatus.Confirmed, tokens: [LyricToken.Create("t3", "丙", new(3_000_000, 4_000_000), TimingStatus.Confirmed)]);
        var project = Project.Create("固定应用", lyrics: LyricsDocument.Create([first, second]));
        var tree = project.LyricPresentation; var program = tree.Programs[0];
        return project with { LyricPresentation = tree with { Programs = tree.Programs.SetItem(0, program with
            { Clips = [new() { Id = "clip", ContainerId = program.DefaultContainerId, LineIds = [first.Id, second.Id] }] }) } };
    }

    private static StyleTemplate Static(string id, RgbaColor color, params LyricStyleProperty[] properties)
        => StyleTemplate.Create(id, id, StyleTemplateKind.Composite, LyricStyle.Default with { SungColor = color, FontSizePx = 88, Opacity = .5f }, properties);
    private static StyleTemplate Global(bool enabled = true, ulong seed = 9, bool extra = false)
    {
        var package = CompositePresetDefinitionTests.ScopedPackage();
        var recipe = new TemplateEffectRecipe("global", "工程强调", TemplateEffectTarget.Application, package.PackageId, package.Revision, "scale",
            enabled: enabled, readScope: ScriptReadScope.Project, fixedSeed: seed);
        return StyleTemplate.Create("global", "全局组合", StyleTemplateKind.Composite,
            LyricStyle.Default with { SungColor = RgbaColor.Black }, [LyricStyleProperty.SungFill], extra ? [recipe,
                new("added", "新增配方", TemplateEffectTarget.Application, package.PackageId, package.Revision, "scale")] : [recipe], [package]);
    }

    private static Project Apply(Project source, StyleTemplate preset, ProjectEffectBinding target, IReadOnlyDictionary<string, string>? inputs = null)
    {
        Assert.True(PresetApplicationsEditor.TryApply(source, preset, [target], inputs, out var result, out var reason), reason);
        return result;
    }

    [Fact]
    public void 未覆写的文字对象可先于行解析_按装载路径继承且不覆盖逐字模板()
    {
        var source = Apply(Source(), Static("clip", RgbaColor.Black, LyricStyleProperty.Opacity),
            new(ProjectEffectBindingKind.Clips, ids: ["clip"]));
        var resolver = new PresetStyleResolver(source.StyleOverride, source.Lyrics, source.PresetApplications, source.LyricPresentation);
        var first = resolver.ResolveLyrics("l1", "t1", "clip");
        Assert.Same(first, resolver.ResolveLyrics("l1", "t2", "clip"));
        Assert.Same(first, resolver.ResolveLyrics("l1", clipId: "clip"));
        Assert.NotEqual(first.Style.Opacity, resolver.ResolveLyrics("l1", "t2").Style.Opacity);
        Assert.Throws<ArgumentException>(() => resolver.ResolveLyrics("l1", "t3", "clip"));

        var changed = Apply(source, Static("token", RgbaColor.Black, LyricStyleProperty.SungFill),
            new(ProjectEffectBindingKind.Tokens, ids: ["t2"]));
        var withToken = new PresetStyleResolver(changed.StyleOverride, changed.Lyrics, changed.PresetApplications, changed.LyricPresentation);
        var parent = withToken.ResolveLyrics("l1", clipId: "clip");
        Assert.Same(parent, withToken.ResolveLyrics("l1", "t1", "clip"));
        var own = withToken.ResolveLyrics("l1", "t2", "clip");
        Assert.NotEqual(parent.Sources[LyricStyleProperty.SungFill], own.Sources[LyricStyleProperty.SungFill]);
        Assert.Equal(RgbaColor.Black, own.Style.SungColor);
    }

    [Fact]
    public void 每层手动覆写优先于同层模板且下层模板覆盖上层手动值()
    {
        var source = Source();
        var branch = source.Lyrics.Branches[0];
        var line = branch.Lines[0];
        var tree = source.LyricPresentation;
        var program = tree.Programs[0];
        var root = program.RootContainerId;
        var child = program.DefaultContainerId;
        var project = source with
        {
            StyleOverride = new() { Opacity = .1f },
            Lyrics = source.Lyrics.ReplaceBranch(branch with { StyleOverride = new() { Opacity = .2f },
                Lines = branch.Lines.SetItem(0, line with { StyleOverride = new() { Opacity = .6f },
                    Tokens = line.Tokens.SetItem(0, line.Tokens[0] with { StyleOverride = new() { Opacity = .7f } }) }) }),
            LyricPresentation = tree with
            {
                Nodes = [.. tree.Nodes.Select(node => node.Id == root ? node with { StyleOverride = new() { Opacity = .3f } } : node)],
                Programs = [program with { Clips = [program.Clips[0] with { StyleOverride = new() { Opacity = .4f } }] }],
            },
        };
        ProjectEffectBinding[] targets = [new(ProjectEffectBindingKind.Project), new(ProjectEffectBindingKind.Branch, "primary"),
            new(ProjectEffectBindingKind.Node, root, includeDescendants: true), new(ProjectEffectBindingKind.Node, child),
            new(ProjectEffectBindingKind.Clips, ids: ["clip"]), new(ProjectEffectBindingKind.Lines, ids: ["l1"]),
            new(ProjectEffectBindingKind.Tokens, ids: ["t1"])];
        var template = Static("all", RgbaColor.Black, LyricStyleProperty.Opacity);
        Assert.True(PresetApplicationsEditor.TryApply(project, template, targets, null, out project, out var reason), reason);
        var resolver = new PresetStyleResolver(project.StyleOverride, project.Lyrics, project.PresetApplications, project.LyricPresentation);
        var onlyProject = new PresetStyleResolver(project.StyleOverride, source.Lyrics, new([project.PresetApplications.Items[0]]), tree);
        Assert.Equal(.1f, onlyProject.ResolveLyrics("l2").Style.Opacity);
        Assert.Equal("styleOverride", onlyProject.ResolveLyrics("l2").Sources[LyricStyleProperty.Opacity]);
        Assert.Equal("default", resolver.ResolveLyrics("l2").Sources[LyricStyleProperty.Scale]);
        Assert.Equal(.2f, resolver.ResolveLyrics("l2").Style.Opacity);
        Assert.Equal(.3f, resolver.ResolveLyrics("l2", nodePath: [root, child, "line"]).Style.Opacity);
        var nested = resolver.ResolveLyrics("l2", nodePath: [root, child]);
        Assert.Equal(.5f, nested.Style.Opacity);
        Assert.Equal($"presetApplications.{project.PresetApplications.Items[3].Id}.snapshot.style", nested.Sources[LyricStyleProperty.Opacity]);
        Assert.Equal(.4f, resolver.ResolveLyrics("l2", clipId: "clip", nodePath: [root, child]).Style.Opacity);
        Assert.Equal(.6f, resolver.ResolveLyrics("l1", clipId: "clip", nodePath: [root, child]).Style.Opacity);
        Assert.Equal(.7f, resolver.ResolveLyrics("l1", "t1", "clip", [root, child]).Style.Opacity);
    }

    [Fact]
    public void 工程节点片段材质覆写往返并使用歌词两态的真实路径()
    {
        using TemporaryDirectory directory = new();
        var project = Source();
        var package = MixedEffectPackageFixture.MaterialContents();
        var material = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "ink");
        var overlay = new LyricStyleOverride { UnsungFill = new FillSpecOverride { Material = material },
            SungFill = new FillSpecOverride { Material = material } };
        var tree = project.LyricPresentation;
        var program = tree.Programs[0];
        string root = program.RootContainerId;
        project = project with { StyleOverride = overlay, Effects = new([package]), LyricPresentation = tree with
        {
            Nodes = [.. tree.Nodes.Select(node => node with { StyleOverride = node.Id == root ? overlay : LyricStyleOverride.Empty })],
            Programs = [program with { Clips = [program.Clips[0] with { StyleOverride = overlay }] }],
        } };
        ProjectStore.Save(project, directory.Path);
        var loaded = ProjectStore.Load(directory.Path);
        Assert.False(loaded.Report.HasErrors, loaded.Report.ToSummary());
        var copy = loaded.Project!;
        Assert.Null(copy.LyricPresentation.FindNode(program.DefaultContainerId)!.StyleOverride);
        Assert.Equal(project.LyricPresentation.Programs[0].Clips[0], copy.LyricPresentation.Programs[0].Clips[0]);
        var references = SourceMaterialCatalog.Collect(copy);
        Assert.Equal(6, references.Length);
        var resolver = new PresetStyleResolver(copy.StyleOverride, copy.Lyrics, copy.PresetApplications, copy.LyricPresentation);
        Check(resolver.ResolveLyrics("l1"), "styleOverride");
        Check(resolver.ResolveLyrics("l1", nodePath: [root, program.DefaultContainerId]), $"lyricPresentation.nodes.{root}.styleOverride");
        Check(resolver.ResolveLyrics("l1", clipId: "clip", nodePath: [root]), $"lyricPresentation.programs.{program.Id}.clips.clip.styleOverride");

        void Check(PresetStyleResolution resolved, string path)
        {
            var unsung = resolved.MaterialReference(LyricStyleProperty.UnsungFill)!;
            var sung = resolved.MaterialReference(LyricStyleProperty.SungFill)!;
            Assert.Equal(path + ".unsung.fill", unsung.Path);
            Assert.Equal(path + ".sung.fill", sung.Path);
            Assert.Contains(unsung, references);
            Assert.Contains(sung, references);
        }
    }

    [Fact]
    public void 逐层材质定位区分预设继承跟随和显式已唱覆盖()
    {
        var package = MixedEffectPackageFixture.Contents();
        var ink = new StrokeSpec { Material = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "ink") };
        var plain = StrokeSpec.Create(RgbaColor.Black, 2);
        var style = LyricStyle.Default with { Unsung = LyricStyle.Default.Unsung with { Strokes = [plain, ink, plain, ink] } };
        var preset = StyleTemplate.Create("layered", "描边", StyleTemplateKind.Composite, style,
            [LyricStyleProperty.UnsungStrokes], packages: [package]);
        var project = Apply(Source(), preset, new(ProjectEffectBindingKind.Project));
        var program = project.LyricPresentation.Programs[0];
        var clip = program.Clips[0] with { StyleOverride = new()
        {
            Sung = new() { Strokes = OptionalValue.Set(Followable.Set<StrokeLayers>([ink, plain, ink])) },
        } };
        project = project with { LyricPresentation = project.LyricPresentation with { Programs = [program with { Clips = [clip] }] } };
        var catalog = SourceMaterialCatalog.Collect(project);
        var resolver = new PresetStyleResolver(project.StyleOverride, project.Lyrics, project.PresetApplications, project.LyricPresentation);
        var inherited = resolver.ResolveLyrics("l1", "t1");
        const LyricStyleProperty unsung = LyricStyleProperty.UnsungStrokes, sung = LyricStyleProperty.SungStrokes;
        var outer = inherited.MaterialReference(unsung, 3)!;
        Assert.Equal($"presetApplications.{Assert.Single(project.PresetApplications.Items).Id}.snapshot.style.unsung.strokes.3.material", outer.Path);
        Assert.Contains(outer, catalog);
        Assert.Equal(outer, inherited.MaterialReference(sung, 3));
        Assert.Null(inherited.MaterialReference(unsung));
        Assert.Null(inherited.MaterialReference(sung, 2));

        var explicitStyle = resolver.ResolveLyrics("l1", "t1", clipId: "clip");
        Assert.Equal(outer, explicitStyle.MaterialReference(unsung, 3));
        Assert.Null(explicitStyle.MaterialReference(sung, 3));
        Assert.Null(explicitStyle.MaterialReference(sung, 1));
        Assert.NotNull(explicitStyle.MaterialReference(sung));
        Assert.Equal(explicitStyle.MaterialReference(sung), explicitStyle.MaterialReference(sung, 0));
        var third = explicitStyle.MaterialReference(sung, 2)!;
        Assert.Equal($"lyricPresentation.programs.{program.Id}.clips.clip.styleOverride.sung.strokes.2.material", third.Path);
        Assert.Contains(third, catalog);
        Assert.True(SourceMaterialCatalog.IsSung(third));
        Assert.Throws<ArgumentOutOfRangeException>(() => inherited.MaterialReference(unsung, -1));
        Assert.Throws<ArgumentOutOfRangeException>(() => inherited.MaterialReference(sung, StrokeLayers.MaxCount));
        Assert.Throws<ArgumentOutOfRangeException>(() => inherited.MaterialReference(LyricStyleProperty.SungFill, 1));

        var scene = resolver.ResolveLineAppearance(explicitStyle.Style, "cue.appearance.custom", "l1");
        Assert.Equal("cue.appearance.custom.pending.strokes.3.material", scene.MaterialReference(unsung, 3)!.Path);
        Assert.Equal("cue.appearance.custom.elapsed.strokes.2.material", scene.MaterialReference(sung, 2)!.Path);
    }

    [Fact]
    public void 工程节点片段非法覆写分别报告源位置()
    {
        var project = Source();
        var tree = project.LyricPresentation;
        var node = tree.Nodes[0];
        var program = tree.Programs[0];
        var invalid = new LyricStyleOverride { Opacity = 2 };
        project = project with { StyleOverride = invalid, LyricPresentation = tree with
        {
            Nodes = tree.Nodes.SetItem(0, node with { StyleOverride = invalid }),
            Programs = [program with { Clips = [program.Clips[0] with { StyleOverride = invalid }] }],
        } };
        var issues = ProjectValidator.Validate(project, ValidationContext.Export).Issues;
        Assert.Contains(issues, issue => issue.Location == "styleOverride.opacity");
        Assert.Contains(issues, issue => issue.Location == $"lyricPresentation.nodes.{node.Id}.styleOverride.opacity");
        Assert.Contains(issues, issue => issue.Location == $"lyricPresentation.programs.{program.Id}.clips.clip.styleOverride.opacity");
    }

    [Fact]
    public void 配方微调独立投影严格校验按键保留并可分层恢复()
    {
        var files = EffectPackageFixture.Files();
        files["assets/image.png"] = [1];
        var manifest = EffectPackageFixture.NineParametersManifest(files);
        manifest["exports"]![0]!["bindingKinds"] = new JsonArray("project", "lines");
        var package = EffectPackageContents.Create(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files), EffectPackageFixture.Profile);
        var recipe = new TemplateEffectRecipe("global", "效果", TemplateEffectTarget.Application, package.PackageId,
            package.Revision, "scale", EffectParameterOverrides.Parse("""{"peak":1.5,"boolean":true}"""), enabled: false);
        var template = StyleTemplate.Create("global", "组合", StyleTemplateKind.Composite, LyricStyle.Default, [], [recipe], [package]);
        var target = new ProjectEffectBinding(ProjectEffectBindingKind.Project);
        var project = Apply(Source(), template, target);
        var original = project.PresetApplications.Items[0];
        string id = original.Id;
        Assert.False(PresetApplicationsEditor.TryForkToTargets(project, id, [target], out var self, out var selfReason));
        Assert.Equal("不能向源应用自身复制。", selfReason);
        Assert.Same(project, self);
        Assert.True(PresetApplicationsEditor.TryPatchRecipeOverride(project, id, "global",
            new(true, EffectParameterOverrides.Parse("""{"peak":3,"integer":9007199254740993}""")), out var edited, out var reason), reason);
        Assert.True(PresetApplicationsEditor.TryPatchRecipeOverride(edited, id, "global",
            new(parameters: EffectParameterOverrides.Parse("""{"text":"fixed"}""")), out edited, out reason), reason);
        var item = edited.PresetApplications.Items[0];
        Assert.Equal(Assert.Single(original.Identities), Assert.Single(item.Identities));
        Assert.NotEqual(original, item);
        var instance = Assert.Single(item.ProjectInstances());
        Assert.True(instance.Enabled);
        Assert.False(Assert.Single((item with { Enabled = false }).ProjectInstances()).Enabled);
        Assert.Equal("""{"boolean":true,"integer":9007199254740993,"peak":3,"text":"fixed"}""", instance.Parameters.Json);
        Assert.Equal("""{"boolean":true,"peak":1.5}""", recipe.Parameters.Json);
        Assert.False(PresetApplicationsEditor.TryPatchRecipeOverride(edited, id, "global",
            new(parameters: EffectParameterOverrides.Parse("""{"peak":5}""")), out var rejected, out _));
        Assert.Same(edited, rejected);
        Assert.False(PresetApplicationsEditor.TryPatchRecipeOverride(edited, id, "missing", new(false), out _, out _));
        using TemporaryDirectory directory = new();
        ProjectStore.Save(edited, directory.Path);
        var copy = ProjectStore.Load(directory.Path).Project!;
        Assert.Equal(edited.PresetApplications, copy.PresetApplications);
        Assert.Equal(edited.PresetApplications.GetHashCode(), copy.PresetApplications.GetHashCode());

        Assert.True(PresetApplicationsEditor.TryForkToTargets(copy, id,
            [new(ProjectEffectBindingKind.Lines, ids: ["l1"]), new(ProjectEffectBindingKind.Lines, ids: ["l2"])], out var forked, out reason), reason);
        var fork = forked.PresetApplications.Items[1];
        Assert.NotEqual(id, fork.Id);
        Assert.NotEqual(instance.Id, Assert.Single(fork.ProjectInstances()).Id);
        Assert.Equal(item.RecipeOverrides, fork.RecipeOverrides);
        Assert.True(PresetApplicationsEditor.TryRestoreRecipeOverride(forked, fork.Id, "global", "peak", out var restored, out reason), reason);
        Assert.Equal("""{"boolean":true,"integer":9007199254740993,"peak":1.5,"text":"fixed"}""",
            restored.PresetApplications.Items[1].ProjectInstances()[0].Parameters.Json);
        Assert.Equal(instance.Parameters, restored.PresetApplications.Items[2].ProjectInstances()[0].Parameters);
        Assert.True(PresetApplicationsEditor.TryRestoreRecipeOverride(restored, fork.Id, "global", null, out restored, out reason), reason);
        Assert.Empty(restored.PresetApplications.Items[1].RecipeOverrides);
        Assert.True(PresetApplicationsEditor.TryRestoreRecipeOverride(restored, id, null, null, out restored, out reason), reason);
        Assert.Empty(restored.PresetApplications.Items[0].RecipeOverrides);

        Assert.True(PresetApplicationsEditor.TryUpdate(edited, id, Global(), null, out var updated, out reason), reason);
        Assert.Equal("""{"peak":3}""", updated.PresetApplications.Items[0].RecipeOverrides["global"].Parameters!.Json);
        var different = StyleTemplate.Create("other", "另一组合", template.Kind, template.Style, [], [recipe], [package]);
        Assert.Empty(Apply(edited, different, target).PresetApplications.Items[0].RecipeOverrides);
    }

    [Fact]
    public void 更新删除配方时同时清理覆写与其独占的具名输入()
    {
        var package = CompositePresetDefinitionTests.ScopedPackage();
        var recipe = new TemplateEffectRecipe("removed", "旧效果", TemplateEffectTarget.Application, package.PackageId,
            package.Revision, "scale", readScope: ScriptReadScope.BranchInput, branchInput: "vocals");
        var template = StyleTemplate.Create("global", "组合", StyleTemplateKind.Composite, LyricStyle.Default, [], [recipe], [package]);
        var source = Apply(Source(), template, new(ProjectEffectBindingKind.Project),
            new Dictionary<string, string> { ["vocals"] = "primary" });
        var id = source.PresetApplications.Items[0].Id;
        Assert.True(PresetApplicationsEditor.TryPatchRecipeOverride(source, id, "removed", new(false), out var edited, out var reason), reason);
        Assert.True(PresetApplicationsEditor.TryUpdate(edited, id, Global(), null, out var updated, out reason), reason);
        var item = Assert.Single(updated.PresetApplications.Items);
        Assert.Empty(item.RecipeOverrides);
        Assert.Empty(item.BranchInputs);
        Assert.Equal("global", Assert.Single(item.Identities).RecipeId);
    }

    [Fact]
    public void 全局单实例与局部玻璃并存移除局部恢复继承且不写入歌词源()
    {
        var source = Source(); var global = Apply(source, Global(), new(ProjectEffectBindingKind.Project));
        var package = MixedEffectPackageFixture.MaterialContents(); var glass = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "ink");
        var local = StyleTemplate.Create("glass", "局部玻璃", StyleTemplateKind.Composite,
            LyricStyle.Default with { UnsungFill = new() { Material = glass } }, [LyricStyleProperty.UnsungFill], packages: [package]);
        var project = Apply(global, local, new(ProjectEffectBindingKind.Lines, ids: ["l1"]));
        Assert.Equal(source.LyricStyle, project.LyricStyle); Assert.Equal(source.Lyrics, project.Lyrics);
        var style = PresetApplicationsProjection.ResolveLyrics(project, "l1", "t1"); Assert.Equal(glass, style.UnsungFill.Material); Assert.Equal(RgbaColor.Black, style.SungColor);
        var instance = Assert.Single(PresetApplicationsProjection.Effects(project).Instances);
        Assert.Equal(ProjectEffectBindingKind.Project, instance.Binding.Kind); Assert.Equal("project", instance.Subscription.Kind); Assert.Equal(9UL, instance.Seed);
        Assert.Equal(source.LyricStyle.UnsungFill, PresetApplicationsProjection.ResolveLyrics(project, "l2").UnsungFill);
        var removed = PresetApplicationsEditor.Remove(project, [new(ProjectEffectBindingKind.Lines, ids: ["l1"])]);
        Assert.Single(removed.PresetApplications.Items); Assert.Equal(instance, Assert.Single(PresetApplicationsProjection.Effects(removed).Instances));
        Assert.Equal(source.LyricStyle.UnsungFill, PresetApplicationsProjection.ResolveLyrics(removed, "l1").UnsungFill);
        Assert.Equal("EffectPackageInUse", Assert.Throws<EffectPackageException>(() => ProjectEffectsEditor.Unregister(project, package.PackageId, package.Revision)).Code);
    }

    [Fact]
    public void 属性逐层继承真实节点和片段上下文且效果祖先先于局部()
    {
        var source = Source(); var regular = source.LyricPresentation.Programs[0].DefaultContainerId; var root = source.LyricPresentation.Programs[0].RootContainerId;
        var white = new RgbaColor(255, 255, 255, 255); var red = new RgbaColor(220, 30, 30, 255); var blue = new RgbaColor(30, 30, 220, 255);
        var project = Apply(source, Static("token", white, LyricStyleProperty.Opacity), new(ProjectEffectBindingKind.Tokens, ids: ["t1"]));
        project = Apply(project, Global(), new(ProjectEffectBindingKind.Project));
        project = Apply(project, Static("branch", white, LyricStyleProperty.FontSizePx), new(ProjectEffectBindingKind.Branch, id: "primary"));
        project = Apply(project, Static("node", red, LyricStyleProperty.SungFill), new(ProjectEffectBindingKind.Node, id: root, includeDescendants: true));
        var context = new[] { root, regular }; var style = PresetApplicationsProjection.ResolveLyrics(project, "l1", "t1", nodePath: context);
        Assert.Equal(red, style.SungColor); Assert.Equal(88, style.FontSizePx); Assert.Equal(.5f, style.Opacity);
        project = Apply(project, Static("clip", blue, LyricStyleProperty.SungFill), new(ProjectEffectBindingKind.Clips, ids: ["clip"]));
        Assert.Equal(blue, PresetApplicationsProjection.ResolveLyrics(project, "l1", "t1", "clip", context).SungColor);
        project = Apply(project, Static("line", white, LyricStyleProperty.SungFill), new(ProjectEffectBindingKind.Lines, ids: ["l1"]));
        Assert.Equal(white, PresetApplicationsProjection.ResolveLyrics(project, "l1", "t1", "clip", context).SungColor);
        var markResolved = PresetApplicationsProjection.ResolveMark(project, SceneTextAppearance.Default.ToLyricStyle(), context);
        Assert.Equal(red, markResolved.SungColor);
        Assert.NotEqual(88, markResolved.FontSizePx);
        var noDescendants = Apply(Source(), Static("self", red, LyricStyleProperty.SungFill), new(ProjectEffectBindingKind.Node, id: root));
        Assert.Equal(Source().LyricStyle.SungColor, PresetApplicationsProjection.ResolveLyrics(noDescendants, "l1", nodePath: context).SungColor);
        Assert.Equal(red, PresetApplicationsProjection.ResolveLyrics(noDescendants, "l1", nodePath: [root]).SungColor);
    }

    [Fact]
    public void 明确更新保留身份种子启停新增配方创建独立身份重复更新无变化()
    {
        var source = Source(); var project = Apply(source, Global(enabled: false), new(ProjectEffectBindingKind.Project));
        var item = Assert.Single(project.PresetApplications.Items); var identity = Assert.Single(item.Identities);
        project = PresetApplicationsEditor.SetEnabled(project, item.Id, false);
        Assert.True(PresetApplicationsEditor.TryUpdate(project, item.Id, Global(enabled: true, seed: 20, extra: true), null, out var updated, out var reason), reason);
        var application = Assert.Single(updated.PresetApplications.Items); Assert.False(application.Enabled); Assert.Equal(item.Id, application.Id);
        var old = application.Identities.Single(member => member.RecipeId == "global"); Assert.Equal(identity.InstanceId, old.InstanceId); Assert.Equal(9UL, old.Seed); Assert.True(old.Enabled);
        Assert.NotEqual(old.InstanceId, application.Identities.Single(member => member.RecipeId == "added").InstanceId);
        Assert.All(PresetApplicationsProjection.Effects(updated).Instances, instance => Assert.False(instance.Enabled));
        Assert.True(PresetApplicationsEditor.TryUpdate(updated, item.Id, Global(enabled: true, seed: 20, extra: true), null, out var repeated, out reason), reason);
        Assert.Same(updated, repeated); Assert.Same(updated, PresetApplicationsEditor.SetEnabled(updated, item.Id, false));
        Assert.False(PresetApplicationsEditor.TryUpdate(updated, item.Id, Static("different", RgbaColor.Black, LyricStyleProperty.SungFill), null, out var rejected, out _)); Assert.Same(updated, rejected);
        var replaced = Apply(updated, Static("different", RgbaColor.Black, LyricStyleProperty.SungFill), new(ProjectEffectBindingKind.Project));
        Assert.Single(replaced.PresetApplications.Items); Assert.Empty(PresetApplicationsProjection.Effects(replaced).Instances);
    }

    [Fact]
    public void 更新配方默认停用保留实例身份且恢复覆写后使用新默认()
    {
        var initial = Apply(Source(), Global(), new(ProjectEffectBindingKind.Project));
        var before = Assert.Single(initial.PresetApplications.Items);
        var instance = Assert.Single(before.ProjectInstances());
        Assert.True(instance.Enabled);

        Assert.True(PresetApplicationsEditor.TryUpdate(initial, before.Id, Global(enabled: false), null, out var updated, out var reason), reason);
        var after = Assert.Single(updated.PresetApplications.Items);
        Assert.Empty(after.RecipeOverrides);
        Assert.False(Assert.Single(after.Identities).Enabled);
        Assert.Equal(instance with { Enabled = false }, Assert.Single(PresetApplicationsProjection.Effects(updated).Instances));

        // 历史工程可能已保存了与配方快照不一致的实例开关。
        var legacy = new PresetApplication(after.Id, after.Target, after.Snapshot, before.Identities);
        Assert.False(Assert.Single(legacy.ProjectInstances()).Enabled);

        Assert.True(PresetApplicationsEditor.TryPatchRecipeOverride(updated, before.Id, "global", new(true), out var patched, out reason), reason);
        Assert.True(Assert.Single(PresetApplicationsProjection.Effects(patched).Instances).Enabled);
        Assert.True(PresetApplicationsEditor.TryRestoreRecipeOverride(patched, before.Id, "global", null, out var restored, out reason), reason);
        Assert.False(Assert.Single(PresetApplicationsProjection.Effects(restored).Instances).Enabled);
    }

    [Fact]
    public void 相对目标保留工程分支和动态节点单实例且不扩大文字目标()
    {
        var source = Source(); var package = CompositePresetDefinitionTests.ScopedPackage();
        var config = ScriptConfiguration.Create("words", "逐字", package, "scale", target: ScriptRelativeTarget.TokenFamily,
            readScope: ScriptReadScope.BranchInput, branchInput: "count");
        var preset = StyleTemplate.Create("words", "逐字组合", StyleTemplateKind.Composite, LyricStyle.Default, [], [TemplateEffectRecipe.FromConfiguration("words", config)], [package]);
        var project = Apply(source, preset, new(ProjectEffectBindingKind.Branch, id: "primary"), new Dictionary<string, string> { ["count"] = "primary" });
        var branchInstance = Assert.Single(PresetApplicationsProjection.Effects(project).Instances);
        Assert.Equal(ProjectEffectBindingKind.Branch, branchInstance.Binding.Kind); Assert.Equal("primary", branchInstance.Subscription.BranchId);
        Assert.False(PresetApplicationsEditor.TryApply(source, preset, [new(ProjectEffectBindingKind.Project)], null, out var rejected, out _)); Assert.Same(source, rejected);
        Assert.True(PresetApplicationTargets.CanApply(source, Global(), new(ProjectEffectBindingKind.Tokens, ids: ["t1"]), out _));
        Assert.True(PresetApplicationTargets.CanApply(source, Static("font", RgbaColor.Black, LyricStyleProperty.FontSizePx), new(ProjectEffectBindingKind.Tokens, ids: ["t1"]), out _));
        var node = new ProjectEffectBinding(ProjectEffectBindingKind.Node, id: source.LyricPresentation.Nodes[0].Id, includeDescendants: true);
        var nodeProject = Apply(source, preset, node, new Dictionary<string, string> { ["count"] = "primary" });
        Assert.Equal(node, Assert.Single(PresetApplicationsProjection.Effects(nodeProject).Instances).Binding);
        Assert.Single(PresetApplicationTargets.Resolve(source, new(ProjectEffectBindingKind.Project), TemplateEffectTarget.TokenFamily));
        Assert.Equal(2, PresetApplicationTargets.Resolve(source, new(ProjectEffectBindingKind.Lines, ids: ["l1"]), TemplateEffectTarget.TokenFamily).Length);
    }

    [Fact]
    public void 多选任一对象失效整次取消同一对象或身份重复拒绝()
    {
        var source = Source(); var preset = Global();
        Assert.False(PresetApplicationsEditor.TryApply(source, preset,
            [new(ProjectEffectBindingKind.Lines, ids: ["l1"]), new(ProjectEffectBindingKind.Lines, ids: ["missing"])], null, out var rejected, out _));
        Assert.Same(source, rejected); Assert.Empty(rejected.Effects.Packages);
        Assert.Throws<ArgumentException>(() => new PresetApplication("bad", new(ProjectEffectBindingKind.Lines, ids: ["l1", "l2"]), preset));
        var applied = Apply(source, preset, new(ProjectEffectBindingKind.Project)); var item = Assert.Single(applied.PresetApplications.Items);
        Assert.Throws<ArgumentException>(() => new PresetApplications([item, item]));
        var duplicate = new PresetApplication("other", item.Target, item.Snapshot, item.Identities);
        Assert.Throws<ArgumentException>(() => new PresetApplications([item, duplicate]));
        Assert.Throws<ArgumentException>(() => new PresetApplication("missing-identities", item.Target, preset));
    }

    [Fact]
    public void 顶层目标仍在时坏订阅和相对成员及直接效果缺目标继续报错()
    {
        var source = Source(); var package = CompositePresetDefinitionTests.ScopedPackage();
        var recipe = new TemplateEffectRecipe("relative", "逐字订阅", TemplateEffectTarget.TokenFamily,
            package.PackageId, package.Revision, "scale", readScope: ScriptReadScope.BranchInput, branchInput: "vocals");
        var template = StyleTemplate.Create("relative", "逐字组合", StyleTemplateKind.Composite, source.LyricStyle, [], [recipe], [package]);
        var applied = Apply(source, template, new(ProjectEffectBindingKind.Lines, ids: ["l1"]), new Dictionary<string, string> { ["vocals"] = "primary" });
        var item = Assert.Single(applied.PresetApplications.Items);
        var badInput = new PresetApplication(item.Id, item.Target, item.Snapshot, item.Identities, new Dictionary<string, string> { ["vocals"] = "missing" });
        var identity = item.Identities[0];
        var badMember = new PresetApplication(item.Id, item.Target, item.Snapshot,
            item.Identities.SetItem(0, new(identity.RecipeId, new(ProjectEffectBindingKind.Tokens, ids: ["missing"]), identity.InstanceId, identity.Seed)), item.BranchInputs);
        foreach (var invalid in new[] { badInput, badMember })
        {
            var project = applied with { PresetApplications = new([invalid]) };
            Assert.True(ProjectValidator.Validate(project, ValidationContext.Export).HasErrors);
            Assert.Equal(2, PresetApplicationsProjection.Effects(project).Instances.Length);
        }
        var direct = item.ProjectInstances()[0] with { Binding = new(ProjectEffectBindingKind.Node, id: "missing") };
        var directProject = source with { Effects = new([package], [direct]) };
        Assert.True(ProjectValidator.Validate(directProject, ValidationContext.Export).HasErrors);
        Assert.Equal(direct, Assert.Single(PresetApplicationsProjection.Effects(directProject).Instances));
    }

    [Fact]
    public void 工程快照搬移重开保持身份与完整资源且失效对象保留供移除()
    {
        using TemporaryDirectory directory = new(); string first = directory.FilePath("first");
        var project = Apply(Source(), Global(), new(ProjectEffectBindingKind.Lines, ids: ["l1"]));
        ProjectStore.Save(project, first); string moved = directory.FilePath("moved"); Directory.Move(first, moved);
        var loaded = ProjectStore.Load(moved); Assert.NotNull(loaded.Project); Assert.Equal(project.PresetApplications, loaded.Project.PresetApplications);
        Assert.Equal(PresetApplicationsJson.Encode(project.PresetApplications), PresetApplicationsJson.Encode(loaded.Project.PresetApplications));
        Assert.Equal(project.Lyrics, loaded.Project.Lyrics); Assert.Equal(project.LyricStyle, loaded.Project.LyricStyle);
        Assert.Equal(PresetApplicationsProjection.Effects(project), PresetApplicationsProjection.Effects(loaded.Project));
        var missing = project with { Lyrics = LyricsDocument.Create([project.Lyrics.Lines[1]]) };
        ProjectStore.Save(missing, moved); var invalid = ProjectStore.Load(moved); Assert.NotNull(invalid.Project); Assert.True(invalid.Report.Contains(DiagnosticCode.InvalidEffectInstance));
        Assert.Single(invalid.Project.PresetApplications.Items);
        var removed = PresetApplicationsEditor.Remove(invalid.Project, [new(ProjectEffectBindingKind.Lines, ids: ["l1"])]); Assert.Empty(removed.PresetApplications.Items);
        byte[] bytes = File.ReadAllBytes(Path.Combine(moved, "project.json"));
        Assert.Throws<EffectPackageException>(() => ProjectStore.Save(project with { Effects = ProjectEffects.Empty }, moved)); Assert.Equal(bytes, File.ReadAllBytes(Path.Combine(moved, "project.json")));
    }

    [Theory]
    [InlineData("missing")] [InlineData("snapshot-version")] [InlineData("unknown")] [InlineData("duplicate")] [InlineData("identity")]
    [InlineData("resource")] [InlineData("seed")] [InlineData("package")]
    [InlineData("missing-overrides")] [InlineData("unknown-recipe")] [InlineData("unknown-field")]
    [InlineData("bad-enabled")] [InlineData("bad-parameter")]
    public void 损坏固定应用不返回部分工程并保持原文件(string failure)
    {
        using TemporaryDirectory directory = new(); var project = Apply(Source(), Global(), new(ProjectEffectBindingKind.Project)); ProjectStore.Save(project, directory.Path);
        string path = directory.FilePath("project.json"); var root = JsonNode.Parse(File.ReadAllText(path))!; var item = root["presetApplications"]!["items"]![0]!;
        switch (failure)
        {
            case "missing": root.AsObject().Remove("presetApplications"); break;
            case "missing-overrides": item.AsObject().Remove("recipeOverrides"); break;
            case "unknown-recipe": item["recipeOverrides"]!["removed"] = new JsonObject { ["enabled"] = true }; break;
            case "unknown-field": item["recipeOverrides"]!["global"] = new JsonObject { ["extra"] = 1 }; break;
            case "bad-enabled": item["recipeOverrides"]!["global"] = new JsonObject { ["enabled"] = 1 }; break;
            case "bad-parameter": item["recipeOverrides"]!["global"] = JsonNode.Parse("""{"enabled":false,"parameters":{"peak":5}}"""); break;
            case "snapshot-version": root["presetApplications"]!["templateSchemaVersion"] = 5; break;
            case "unknown": item["song"] = "ignored?"; break;
            case "duplicate": root["presetApplications"]!["items"]!.AsArray().Add(item.DeepClone()); break;
            case "identity": item["identities"]!.AsArray().Clear(); break;
            case "package": root["effects"]!["packages"]!.AsArray().Clear(); break;
            case "seed": item["identities"]![0]!["seed"] = "FFFFFFFFFFFFFFFF"; break;
            case "resource": File.WriteAllText(Path.Combine(directory.Path, ProjectEffectsJson.PackagePath(project.Effects.Packages[0].Revision), "src/PackEffect.cs"), "damaged"); break;
        }
        File.WriteAllText(path, root.ToJsonString()); byte[] bytes = File.ReadAllBytes(path); var result = ProjectStore.Load(directory.Path);
        Assert.Null(result.Project); Assert.True(result.Report.HasErrors); Assert.Equal(bytes, File.ReadAllBytes(path));
    }

    [Fact]
    public void 旧工程格式先于坏预设解析被拒绝()
    {
        using TemporaryDirectory directory = new(); ProjectStore.Save(Source(), directory.Path); string path = directory.FilePath("project.json");
        var root = JsonNode.Parse(File.ReadAllText(path))!; root["applicationVersion"] = "0.41.1"; root["schemaVersion"] = Project.CurrentSchemaVersion - 1; root["presetApplications"] = "bad";
        File.WriteAllText(path, root.ToJsonString()); byte[] bytes = File.ReadAllBytes(path); var result = ProjectStore.Load(directory.Path);
        Assert.Null(result.Project); Assert.True(result.Report.Contains(DiagnosticCode.UnsupportedSchemaVersion));
        Assert.Equal("0.41.1", result.StoredApplicationVersion);
        Assert.DoesNotContain("presetApplications", result.Report.ToSummary(), StringComparison.Ordinal); Assert.Equal(bytes, File.ReadAllBytes(path));
    }

    [Fact]
    public void 自动备份独立保留快照闭包原工程删除后可恢复()
    {
        using TemporaryDirectory directory = new(); var project = Apply(Source(), Global(), new(ProjectEffectBindingKind.Project));
        string original = directory.FilePath("project"); ProjectStore.Save(project, original);
        string backup = AutoSaveStore.Save(project, directory.FilePath("backups"), new DateTimeOffset(2026, 10, 7, 2, 0, 0, TimeSpan.Zero));
        Directory.Delete(original, true); var restored = ProjectStore.Load(backup); Assert.NotNull(restored.Project);
        Assert.Equal(project.PresetApplications, restored.Project.PresetApplications);
        Assert.Equal(PresetApplicationsProjection.Effects(project), PresetApplicationsProjection.Effects(restored.Project));
        Assert.Empty(Directory.GetDirectories(directory.FilePath("backups"), "*.tmp"));
    }

    [Fact]
    public void 仅声明工程绑定的逐字控制器不要求伪造tokens绑定或逐字实例()
    {
        var files = EffectPackageFixture.Files(); var manifest = EffectPackageFixture.Manifest(files);
        manifest["exports"]![0]!["bindingKinds"] = new JsonArray("project");
        var package = EffectPackageContents.Create(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files), EffectPackageFixture.Profile);
        var configuration = ScriptConfiguration.Create("project-only", "工程逐字强调", package, "scale", target: ScriptRelativeTarget.TokenFamily);
        var preset = StyleTemplate.Create("global-words", "逐字组合", StyleTemplateKind.Composite, LyricStyle.Default, [], [TemplateEffectRecipe.FromConfiguration("words", configuration)], [package]);
        var project = Apply(Source(), preset, new(ProjectEffectBindingKind.Project));
        Assert.Equal(ProjectEffectBindingKind.Project, Assert.Single(PresetApplicationsProjection.Effects(project).Instances).Binding.Kind);
        Assert.False(PresetApplicationTargets.CanApply(Source(), preset, new(ProjectEffectBindingKind.Branch, id: "primary"), out _));
    }

    [Fact]
    public void 标记解析器仅响应直接父节点与自身绑定()
    {
        var source = Source();
        var root = source.LyricPresentation.Programs[0].RootContainerId;
        const string indicator = "parent", markId = "child";
        Assert.True(SceneTreeEditor.TryAddNodes(source,
            [new() { Id = indicator, ParentId = root }, new() { Id = markId, ParentId = indicator }],
            out source, out var report), report.ToSummary());

        var white = new RgbaColor(255, 255, 255, 255);
        var red = new RgbaColor(220, 30, 30, 255);
        var blue = new RgbaColor(30, 30, 220, 255);
        var green = new RgbaColor(30, 200, 80, 255);
        var project = Apply(source, Static("proj", white, LyricStyleProperty.SungFill), new(ProjectEffectBindingKind.Project));
        project = Apply(project, Static("branch", white, LyricStyleProperty.FontSizePx), new(ProjectEffectBindingKind.Branch, id: "primary"));
        project = Apply(project, Static("root-node", red, LyricStyleProperty.SungFill), new(ProjectEffectBindingKind.Node, id: root, includeDescendants: true));

        var baseStyle = SceneTextAppearance.Default.ToLyricStyle();
        var unresolvedFromLyricPresets = PresetApplicationsProjection.ResolveMark(project, baseStyle, [root, indicator, markId], "primary");
        Assert.Equal(baseStyle.SungColor, unresolvedFromLyricPresets.SungColor);
        Assert.Equal(baseStyle.FontSizePx, unresolvedFromLyricPresets.FontSizePx);

        project = Apply(project, Static("countdown-node", blue, LyricStyleProperty.SungFill), new(ProjectEffectBindingKind.Node, id: indicator, includeDescendants: true));
        Assert.Equal(blue, PresetApplicationsProjection.ResolveMark(project, baseStyle, [root, indicator, markId], "primary").SungColor);

        project = Apply(project, Static("mark-node", green, LyricStyleProperty.SungFill), new(ProjectEffectBindingKind.Node, id: markId));
        Assert.Equal(green, PresetApplicationsProjection.ResolveMark(project, baseStyle, [root, indicator, markId], "primary").SungColor);
    }
}
