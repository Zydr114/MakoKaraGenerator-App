using MakoKaraGenerator.Application.Editing;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.StyleExpressions;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed partial class BackendPresetApplicationCommandTests
{
    [Theory]
    [InlineData("apply")]
    [InlineData("update")]
    [InlineData("forkToTargets")]
    [InlineData("setEnabled")]
    [InlineData("preview")]
    public async Task PresetWritesAndCandidatePreviewReturnContextErrorBeforeCommit(string operation)
    {
        await using var f = await Fixture.CreateAsync();
        var source = f.SessionProject;
        var line = Assert.Single(source.Lyrics.Lines) with { Tokens = [LyricToken.Create("token", "甲")] };
        string[] ids = ["p1", "p2", "p3", "p4"];
        source = source with { Lyrics = source.Lyrics with { Lines = [line] },
            Performers = [.. ids.Select(id => PerformerDefinition.Create(id, id, RgbaColor.Black))] };
        source = PerformerEditUseCase.SetPerformers(source, [new("token", "primary", line.Id, "token")], "set", ids);
        var expression = StyleExpression.Parse("lighten(#112233, 1 / (4 - performer.count))", StyleExpressionResultKind.Color);
        var template = StyleTemplate.Create("paint", "分色", StyleTemplateKind.Composite,
            LyricStyle.Default with { UnsungFill = new() { Material = new MaterialSpec.ColorExpression(expression) } },
            [LyricStyleProperty.UnsungFill]);
        string libraryRevision = f.SaveTemplate(template);
        var projectTarget = new ProjectEffectBinding(ProjectEffectBindingKind.Project);
        PresetApplication? app = operation switch
        {
            "update" => new("app", projectTarget, template with { Style = LyricStyle.Default }),
            "setEnabled" => new("app", projectTarget, template, enabled: false),
            "forkToTargets" => new("app", new(ProjectEffectBindingKind.Node,
                id: source.LyricPresentation.FindProgram("primary")!.RootContainerId), template),
            _ => null,
        };
        if (app is not null) source = source with { PresetApplications = new([app]) };
        f.Session.Workspace.Replace(source);

        ProjectCommandDto Patch(float opacity) => new PatchStylesCommandDto([new ProjectStyleTargetDto()], [new StyleOpacityChangeDto(opacity)]);
        AssertAccepted(await f.Command("0", Patch(.4f)));
        AssertAccepted(await f.Command("1", Patch(.7f)));
        AssertAccepted(await f.Command("2", new("history.undo")));
        var before = f.SessionProject;
        var history = f.Session.Workspace.History;
        int undoCount = history.UndoCount, redoCount = history.RedoCount;
        Assert.True(undoCount > 0 && redoCount > 0);

        PresetApplicationTargetDto[] targets = [new("project")];
        string message;
        if (operation == "preview")
        {
            var preview = await f.Session.CapturePresetCandidatePreviewInputAsync("client", "3", template, targets, null,
                new UnusedPreviewFactory(), _ => throw new InvalidOperationException("Rejected preview captured resources."));
            Assert.Null(preview.Input);
            Assert.Null(preview.RuntimeInput);
            Assert.Equal(BackendErrorCode.CommandRejected, preview.Error?.Code);
            Assert.Equal("targets", preview.Error!.Field);
            message = preview.Error.Message;
        }
        else
        {
            ProjectCommandDto command = operation switch
            {
                "apply" => new ApplyPresetApplicationCommandDto("personal", template.Id, libraryRevision, targets, null),
                "update" => new UpdatePresetApplicationCommandDto("app", "personal", template.Id, libraryRevision, null),
                "forkToTargets" => new ForkPresetToTargetsCommandDto("app", targets),
                _ => new SetPresetApplicationEnabledCommandDto("app", true),
            };
            var result = await f.Command("3", command);
            Assert.False(result.Accepted);
            Assert.Equal(BackendErrorCode.CommandRejected, result.Error?.Code);
            Assert.Equal("command", result.Error!.Field);
            message = result.Error.Message;
        }
        Assert.Contains("line " + line.Id + " / token token", message);
        Assert.Contains("unsung.fill [NonFiniteNumber]", message);
        Assert.Contains("非有限", message);
        Assert.Same(before, f.SessionProject);
        Assert.Equal("3", f.SessionRevision);
        Assert.Equal(undoCount, history.UndoCount);
        Assert.Equal(redoCount, history.RedoCount);
    }

    private sealed class UnusedPreviewFactory : IRenderFrameSessionFactory
    {
        public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default)
            => throw new InvalidOperationException("Rejected preview started rendering.");
    }
}
