using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.StyleExpressions;

namespace MakoKaraGenerator.Core.Tests.Persistence;

public sealed class PerformerStylePersistenceTests
{
    [Fact]
    public void ReopenedDefinitionsResolveWithOrderedColorsAndExplicitEmptyTokens()
    {
        using TemporaryDirectory directory = new();
        var color = StyleExpression.Parse("performer.color ?? #FFF", StyleExpressionResultKind.Color);
        var stops = StyleExpression.Parse("hardStops(performer.colors ?? [#FFF])", StyleExpressionResultKind.Stops);
        var gradient = new GradientSpec { StopsExpression = stops, AngleDegrees = 72, ColorSpace = GradientColorSpace.Hsv };
        var definition = LyricStyle.Default with
        {
            UnsungGradientSpec = gradient,
            SungFill = new() { Material = new MaterialSpec.ColorExpression(color) },
            Shadow = new() { Gradient = gradient }, Glow = new() { ColorExpression = color },
            Wipe = new() { Highlight = new() { ColorExpression = color } },
        };
        var a = PerformerDefinition.Create("a", " A ", new(1, 2, 3, 255));
        var b = PerformerDefinition.Create("b", "B", new(1, 2, 3, 254));
        var line = LyricLine.Create("line", "abc", tokens: [
            LyricToken.Create("inherit", "a"),
            LyricToken.Create("empty", "b") with { PerformerIds = [] },
            LyricToken.Create("solo", "c") with
            {
                PerformerIds = ["a"], StyleOverride = new() { Glow = new GlowSpecOverride { ColorExpression = null } },
            }]);
        var lyrics = LyricsDocument.Create([line]);
        lyrics = lyrics.ReplaceBranch(lyrics.PrimaryBranch! with { PerformerIds = ["b", "deleted", "a"] });
        var project = Project.Create("分色", lyrics: lyrics, styleOverride: LyricStyleOverride.FromStyle(definition))
            with { Performers = [a, b] };
        ProjectStore.Save(project, directory.Path);
        var loaded = ProjectStore.Load(directory.Path);
        Assert.False(loaded.Report.HasErrors, loaded.Report.ToSummary());
        Assert.Contains(loaded.Report.Issues, issue => issue.Severity == IssueSeverity.Warning && issue.Code == DiagnosticCode.MissingPerformer);
        Assert.Equal(project, loaded.Project);
        Assert.Equal(project.GetHashCode(), loaded.Project!.GetHashCode());
        var resolver = new PresetStyleResolver(loaded.Project.StyleOverride, loaded.Project.Lyrics, loaded.Project.PresetApplications,
            loaded.Project.LyricPresentation, loaded.Project.Performers);
        Assert.True(resolver.ResolveTarget().Definition.ContainsExpressions);
        var inherited = resolver.ResolveLyrics("line", "inherit");
        Assert.Same(inherited, resolver.ResolveLyrics("line", "inherit"));
        Assert.False(inherited.Style.ContainsExpressions);
        Assert.True(inherited.Style.IsValid);
        Assert.Equal(72, inherited.Style.UnsungGradientSpec!.AngleDegrees);
        Assert.Equal(b.Color, inherited.Style.UnsungGradientSpec.Stops[0].Color);
        Assert.Equal(a.Color, inherited.Style.UnsungGradientSpec.Stops[^1].Color);
        Assert.Equal(b.Color, inherited.Style.SungColor);
        var empty = resolver.ResolveLyrics("line", "empty").Style;
        Assert.Null(empty.Shadow!.Gradient);
        Assert.Equal(RgbaColor.White, empty.Shadow.Color);
        Assert.Equal(RgbaColor.White, Assert.IsType<MaterialSpec.Solid>(empty.UnsungFill.Material).Color);
        var solo = resolver.ResolveLyrics("line", "solo").Style;
        Assert.Equal(a.Color, solo.Wipe.Highlight!.Color);
        Assert.Equal(RgbaColor.White, solo.Glow!.Color);
        Assert.Same(solo, solo.EvaluateExpressions([]));

        var file = Path.Combine(directory.Path, ProjectJson.ProjectFileName);
        var json = JsonNode.Parse(File.ReadAllText(file))!;
        var savedGradient = json["styleOverride"]!["unsung"]!["fill"]!["gradient"]!.AsObject();
        Assert.False(savedGradient.ContainsKey("stops"));
        savedGradient["stops"] = new JsonArray();
        File.WriteAllText(file, json.ToJsonString());
        Assert.Null(ProjectStore.Load(directory.Path).Project);
        savedGradient.Remove("stops");
        savedGradient["stopsExpression"] = "#fff";
        File.WriteAllText(file, json.ToJsonString());
        Assert.Null(ProjectStore.Load(directory.Path).Project);
    }
}
