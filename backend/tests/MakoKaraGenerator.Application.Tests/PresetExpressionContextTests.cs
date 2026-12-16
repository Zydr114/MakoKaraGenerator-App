using MakoKaraGenerator.Application.Editing;
using MakoKaraGenerator.Core.Commands;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.StyleExpressions;

namespace MakoKaraGenerator.Application.Tests;

public sealed class PresetExpressionContextTests
{
    private static readonly string[] Performers = ["p1", "p2", "p3", "p4"];
    private static readonly ProjectEffectBinding Token = new(ProjectEffectBindingKind.Tokens, ids: ["token1"]);
    private static readonly ProjectEffectBinding SafeToken = new(ProjectEffectBindingKind.Tokens, ids: ["token2"]);

    private static StyleTemplate Template(bool expression = true)
    {
        var style = LyricStyle.Default;
        if (expression)
            style = style with { UnsungFill = new() { Material = new MaterialSpec.ColorExpression(StyleExpression.Parse(
                "lighten(#112233, 1 / (4 - performer.count))", StyleExpressionResultKind.Color)) } };
        return StyleTemplate.Create("paint", "分色", StyleTemplateKind.Composite, style, [LyricStyleProperty.UnsungFill]);
    }

    private static Project ProjectWithSlots(bool annotated = true)
    {
        LyricLine Line(int index) => LyricLine.Create("line" + index, "词", new(index * 1_000_000, (index + 1) * 1_000_000),
            TimingStatus.Imported, [LyricToken.Create("token" + index, "词")]);
        var project = Project.Create("分色", lyrics: LyricsDocument.Create([Line(1), Line(2)])) with
        { Performers = [.. Performers.Select(id => PerformerDefinition.Create(id, id, RgbaColor.Black))] };
        Assert.True(BasicLayoutOperation.TryPreview(project, "primary", BasicLayoutPreset.KaraokeDouble, null,
            new("双行", ["一", "二"], "选", "留"), out var layout, out var error), error?.ToString());
        project = layout.Result;
        var program = project.LyricPresentation.FindProgram("primary")!;
        Assert.True(SceneTreeEditor.TrySetClip(project, "primary", new() { Id = "clip", ContainerId = program.DefaultContainerId,
            LineIds = ["line1", "line2"] }, out project, out _));
        return annotated ? Annotate(project) : project;
    }

    private static Project Annotate(Project project) =>
        PerformerEditUseCase.SetPerformers(project, [new("token", "primary", "line1", "token1")], "set", Performers);

    private static string Slot(Project project, string line)
    {
        var tree = project.LyricPresentation;
        var location = new LyricStyleContext(tree, project.Lyrics.PrimaryBranch!, tree.FindProgram("primary")!).Locate(line);
        Assert.NotEqual(location.ContainerId, location.NodeId);
        return location.NodeId;
    }

    private static void AssertAtomicRejection(ProjectWorkspace workspace, Func<PreparedPresetApplicationsEdit> prepare)
    {
        var before = workspace.Execute(ProjectCommand.Create("keep", p => p with { Name = "keep" }));
        var redo = workspace.Execute(ProjectCommand.Create("redo", p => p with { Name = "redo" }));
        Assert.Same(before, workspace.Undo());
        var generation = workspace.Generation;
        int events = 0;
        workspace.History.Changed += (_, _) => events++;
        var prepared = prepare();
        Assert.False(prepared.Accepted);
        var result = PresetApplicationsEditUseCase.CommitPrepared(workspace, prepared);
        Assert.False(result.Accepted);
        Assert.False(result.Changed);
        Assert.Contains("line line1 / token token1", result.Error);
        Assert.Contains("unsung.fill [NonFiniteNumber]", result.Error);
        Assert.Contains("非有限", result.Error);
        Assert.Same(before, result.Project);
        Assert.Same(before, workspace.Project);
        Assert.Equal(generation, workspace.Generation);
        Assert.Equal(0, events);
        Assert.Equal("keep", workspace.UndoName);
        Assert.Equal("redo", workspace.RedoName);
        Assert.Equal(1, workspace.History.UndoCount);
        Assert.Equal(1, workspace.History.RedoCount);
        Assert.Same(redo, workspace.Redo());
    }

    [Theory]
    [InlineData(ProjectEffectBindingKind.Project)]
    [InlineData(ProjectEffectBindingKind.Branch)]
    [InlineData(ProjectEffectBindingKind.Lines)]
    [InlineData(ProjectEffectBindingKind.Tokens)]
    [InlineData(ProjectEffectBindingKind.Clips)]
    [InlineData(ProjectEffectBindingKind.Node)]
    public void ApplyRejectsNewErrorOnlyAtActualFourPerformerToken(ProjectEffectBindingKind kind)
    {
        var workspace = ProjectWorkspace.Adopt(ProjectWithSlots());
        var binding = kind switch
        {
            ProjectEffectBindingKind.Branch => new(kind, id: "primary"),
            ProjectEffectBindingKind.Lines => new(kind, ids: ["line1"]),
            ProjectEffectBindingKind.Tokens => Token,
            ProjectEffectBindingKind.Clips => new(kind, ids: ["clip"]),
            ProjectEffectBindingKind.Node => new(kind, id: Slot(workspace.Project, "line1"), includeDescendants: true),
            _ => new ProjectEffectBinding(kind),
        };
        AssertAtomicRejection(workspace, () => PresetApplicationsEditUseCase.PrepareApply(workspace, Template(), [SafeToken, binding]));
    }

    [Theory]
    [InlineData("update")]
    [InlineData("forkToTargets")]
    [InlineData("setEnabled")]
    public void OtherWritesRejectNewErrorAndPreserveHistory(string operation)
    {
        var target = operation == "forkToTargets" ? SafeToken : Token;
        var app = new PresetApplication("app", target, Template(operation != "update"), enabled: operation != "setEnabled");
        var workspace = ProjectWorkspace.Adopt(ProjectWithSlots() with { PresetApplications = new([app]) });
        AssertAtomicRejection(workspace, () => operation switch
        {
            "update" => PresetApplicationsEditUseCase.PrepareUpdate(workspace, Template(), ["app"]),
            "forkToTargets" => PresetApplicationsEditUseCase.PrepareForkToTargets(workspace, "app", [Token]),
            _ => PresetApplicationsEditUseCase.PrepareSetEnabled(workspace, ["app"], true),
        });
    }

    [Fact]
    public void NodeChecksDescendantsOnlyOnTheMountedSlot()
    {
        var workspace = ProjectWorkspace.Adopt(ProjectWithSlots());
        var badSlot = Slot(workspace.Project, "line1");
        var safeSlot = Slot(workspace.Project, "line2");
        Assert.NotEqual(badSlot, safeSlot);
        var prepared = PresetApplicationsEditUseCase.PrepareApply(workspace, Template(),
            [new(ProjectEffectBindingKind.Node, id: badSlot), new(ProjectEffectBindingKind.Node, id: safeSlot, includeDescendants: true)]);
        Assert.True(prepared.Accepted, prepared.Error);
    }

    [Fact]
    public void NarrowingNodeBindingOrRemovingSelectedFillExposesParentEvenWithStaticSnapshot()
    {
        var project = ProjectWithSlots(false);
        var slot = Slot(project, "line1");
        var node = new ProjectEffectBinding(ProjectEffectBindingKind.Node, id: slot, includeDescendants: true);
        var workspace = ProjectWorkspace.Adopt(project with { PresetApplications = new([
            new("parent", new(ProjectEffectBindingKind.Project), Template()), new("mask", node, Template(false))]) });
        workspace.Replace(Annotate(workspace.Project));
        AssertAtomicRejection(workspace, () => PresetApplicationsEditUseCase.PrepareApply(workspace, Template(false),
            [new(ProjectEffectBindingKind.Node, id: slot)]));

        var opacity = Template(false) with { Properties = [LyricStyleProperty.Opacity] };
        var update = PresetApplicationsEditUseCase.PrepareUpdate(workspace, opacity, ["mask"]);
        Assert.False(update.Accepted);
        Assert.Contains("unsung.fill [NonFiniteNumber]", update.Error);
        var disable = PresetApplicationsEditUseCase.PrepareSetEnabled(workspace, ["mask"], false);
        Assert.True(disable.Accepted, disable.Error);
    }

    [Fact]
    public void LaterPerformerEditFallsBackPerPropertyAndSameSourceErrorAllowsOtherEdits()
    {
        var workspace = ProjectWorkspace.Adopt(ProjectWithSlots(false));
        var template = Template();
        var apply = PresetApplicationsEditUseCase.PrepareApply(workspace, template, [Token]);
        Assert.True(PresetApplicationsEditUseCase.CommitPrepared(workspace, apply).Accepted);
        var project = workspace.Execute(ProjectCommand.Create("performers", Annotate));
        var resolver = new PresetStyleResolver(project.StyleOverride, project.Lyrics, project.PresetApplications,
            project.LyricPresentation, project.Performers);
        var result = resolver.ResolveLyrics("line1", "token1");
        Assert.Equal("NonFiniteNumber", Assert.Single(result.EvaluationDiagnostics).Code);
        Assert.Equal(new MaterialSpec.Solid(RgbaColor.White), result.Style.UnsungFill.Material);
        Assert.Equal(project.LyricStyle.SungFill, result.Style.SungFill);
        string id = Assert.Single(project.PresetApplications.Items).Id;
        var edit = template with { Style = template.Style with { Opacity = .5f }, Properties = [LyricStyleProperty.UnsungFill, LyricStyleProperty.Opacity] };
        var update = PresetApplicationsEditUseCase.CommitPrepared(workspace, PresetApplicationsEditUseCase.PrepareUpdate(workspace, edit, [id]));
        Assert.True(update.Accepted, update.Error);
        Assert.True(update.Changed);
        var differentExpression = edit with { Style = edit.Style with { UnsungFill = new() { Material = new MaterialSpec.ColorExpression(
            StyleExpression.Parse("lighten(#334455, 1 / (4 - performer.count))", StyleExpressionResultKind.Color)) } } };
        Assert.False(PresetApplicationsEditUseCase.PrepareUpdate(workspace, differentExpression, [id]).Accepted);
        var repair = PresetApplicationsEditUseCase.PrepareUpdate(workspace, Template(false), [id]);
        Assert.True(repair.Accepted, repair.Error);
    }

    [Fact]
    public void InheritedBranchPerformersApplyAtTokenAndExplicitEmptyLineClearsThem()
    {
        var project = PerformerEditUseCase.SetPerformers(ProjectWithSlots(false), [new("branch", "primary", null, null)], "set", Performers);
        var workspace = ProjectWorkspace.Adopt(project);
        AssertAtomicRejection(workspace, () => PresetApplicationsEditUseCase.PrepareApply(workspace, Template(), [Token]));
        workspace.Replace(PerformerEditUseCase.SetPerformers(workspace.Project, [new("line", "primary", "line1", null)], "clear", null));
        var cleared = PresetApplicationsEditUseCase.PrepareApply(workspace, Template(), [Token]);
        Assert.True(cleared.Accepted, cleared.Error);
        var otherLine = PresetApplicationsEditUseCase.PrepareApply(workspace, Template(), [SafeToken]);
        Assert.False(otherLine.Accepted);
        Assert.Contains("token token2", otherLine.Error);
    }

    [Fact]
    public void ManualTokenOverrideAndUnselectedTemplateFillMaskTheError()
    {
        var workspace = ProjectWorkspace.Adopt(ProjectWithSlots());
        var template = Template();
        var unused = PresetApplicationsEditUseCase.PrepareApply(workspace,
            template with { Properties = [LyricStyleProperty.Opacity] }, [Token]);
        Assert.True(unused.Accepted, unused.Error);
        var patch = ProjectStyleEditUseCaseTests.Commit(workspace, new(StyleEditTargetKind.Token, "primary", "line1", "token1"),
            new StyleEditChange.Fill(false, new MaterialSpec.Solid(RgbaColor.Black)));
        Assert.True(patch.Accepted, patch.Error?.Detail);
        var masked = PresetApplicationsEditUseCase.PrepareApply(workspace, template, [new(ProjectEffectBindingKind.Project)]);
        Assert.True(masked.Accepted, masked.Error);
    }
}
