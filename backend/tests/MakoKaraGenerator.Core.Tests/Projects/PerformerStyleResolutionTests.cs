using System.Collections.Immutable;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.StyleExpressions;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Core.Tests.Projects;

public sealed class PerformerStyleResolutionTests
{
    private static readonly ImmutableArray<string> Duet = ["p1", "p2"];
    private static readonly RgbaColor FirstColor = new(230, 30, 60, 180);
    private static readonly RgbaColor SecondColor = new(10, 70, 210);
    private static readonly StyleExpression PerformerColor =
        StyleExpression.Parse("performer.color ?? #FFFFFF", StyleExpressionResultKind.Color);
    private static readonly StyleExpression PerformerStops =
        StyleExpression.Parse("hardStops(performer.colors ?? [#FFFFFF])", StyleExpressionResultKind.Stops);

    public enum Assignment { Inherit, Empty, Duet }

    [Theory]
    [InlineData(Assignment.Inherit, Assignment.Inherit, false)]
    [InlineData(Assignment.Inherit, Assignment.Empty, false)]
    [InlineData(Assignment.Inherit, Assignment.Duet, true)]
    [InlineData(Assignment.Empty, Assignment.Inherit, false)]
    [InlineData(Assignment.Empty, Assignment.Empty, false)]
    [InlineData(Assignment.Empty, Assignment.Duet, true)]
    [InlineData(Assignment.Duet, Assignment.Inherit, true)]
    [InlineData(Assignment.Duet, Assignment.Empty, false)]
    [InlineData(Assignment.Duet, Assignment.Duet, true)]
    public void BranchLineAndTokenInheritOnlyWhenAssignmentIsNull(Assignment branchAssignment, Assignment lineAssignment,
        bool expectedLineDuet)
    {
        var line = CreateLine() with { PerformerIds = Ids(lineAssignment) };
        var branch = LyricsDocument.Create([line]).PrimaryBranch! with { PerformerIds = Ids(branchAssignment) };
        var token = line.Tokens[0];
        string[] expectedLine = expectedLineDuet ? Duet.ToArray() : [];

        Assert.Equal(branchAssignment == Assignment.Duet ? Duet.ToArray() : [],
            PerformerColorResolver.ResolvePerformerIds(branch).ToArray());
        Assert.Equal(expectedLine, PerformerColorResolver.ResolvePerformerIds(branch, line).ToArray());
        Assert.Equal(expectedLine, PerformerColorResolver.ResolvePerformerIds(branch, line, token).ToArray());
        Assert.Empty(PerformerColorResolver.ResolvePerformerIds(branch, line, token with { PerformerIds = [] }));
        Assert.Equal(Duet.ToArray(),
            PerformerColorResolver.ResolvePerformerIds(branch, line, token with { PerformerIds = Duet }).ToArray());
    }

    [Fact]
    public void ValidatorRejectsDuplicateAndBlankPerformerDefinitions()
    {
        var project = CreateProject(CreateLine()) with
        {
            Performers = [PerformerDefinition.Create("p1", "First", FirstColor),
                PerformerDefinition.Create("p1", "Duplicate", SecondColor), new() { Id = " \t", Name = "Blank ID" }],
        };

        var report = ProjectValidator.Validate(project, ValidationContext.Open);

        AssertIssue(report, DiagnosticCode.DuplicateIdentifier, IssueSeverity.Error, "performers[1].id");
        AssertIssue(report, DiagnosticCode.MissingIdentifier, IssueSeverity.Error, "performers[2].id");
    }

    [Fact]
    public void ValidatorRejectsDuplicateAndBlankReferencesAtEveryLyricLevel()
    {
        ImmutableArray<string> invalid = ["p1", "p1", " \t"];
        var line = CreateLine();
        line = line with { PerformerIds = invalid, Tokens = [line.Tokens[0] with { PerformerIds = invalid }] };
        var project = CreateProject(line, invalid);

        var report = ProjectValidator.Validate(project, ValidationContext.Open);

        foreach (string path in new[] { "lyrics.branches[0]", "lyrics.branches[0].lines[0]", "lyrics.branches[0].lines[0].tokens[0]" })
        {
            AssertIssue(report, DiagnosticCode.DuplicateIdentifier, IssueSeverity.Error, path + ".performerIds[1]");
            AssertIssue(report, DiagnosticCode.MissingIdentifier, IssueSeverity.Error, path + ".performerIds[2]");
        }
    }

    [Fact]
    public void DeletedReferencesWarnAndResolverSkipsThemInOrderOrUsesFallback()
    {
        var line = CreateLine();
        line = line with { Tokens = [line.Tokens[0] with { PerformerIds = ["deleted"] }] };
        var project = CreateProject(line, ["deleted", "p2", "p1"]) with
        {
            StyleOverride = new()
            {
                UnsungFill = new FillSpecOverride { Material = new MaterialSpec.ColorExpression(PerformerColor) },
                SungFill = new FillSpecOverride { Material = new MaterialSpec.Gradient(new() { StopsExpression = PerformerStops }) },
            },
        };

        var report = ProjectValidator.Validate(project, ValidationContext.Open);

        Assert.False(report.HasErrors, report.ToSummary());
        AssertIssue(report, DiagnosticCode.MissingPerformer, IssueSeverity.Warning, "lyrics.branches[0].performerIds[0]");
        AssertIssue(report, DiagnosticCode.MissingPerformer, IssueSeverity.Warning, "lyrics.branches[0].lines[0].tokens[0].performerIds[0]");
        var resolver = Resolver(project);
        var lineStyle = resolver.ResolveLyrics(line.Id).Style;
        Assert.Equal(new MaterialSpec.Solid(SecondColor), lineStyle.UnsungFill.Material);
        var gradient = Assert.IsType<MaterialSpec.Gradient>(lineStyle.SungFill.Material).Value;
        Assert.Equal([new GradientStop(0, SecondColor), new(.5, SecondColor), new(.5, FirstColor), new(1, FirstColor)],
            gradient.Stops.ToArray());
        var tokenStyle = resolver.ResolveLyrics(line.Id, line.Tokens[0].Id).Style;
        Assert.Equal(new MaterialSpec.Solid(RgbaColor.White), tokenStyle.UnsungFill.Material);
        Assert.Equal(new MaterialSpec.Solid(RgbaColor.White), tokenStyle.SungFill.Material);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void FixedColorReplacesTemplateExpressionsAtTheSameOrLowerLayer(bool lineOverride)
    {
        RgbaColor fixedColor = new(10, 180, 110);
        var patch = new LyricStyleOverride
        {
            SungColor = fixedColor,
            Unsung = new()
            {
                Fill = new FillSpecOverride { Material = new MaterialSpec.Solid(fixedColor) },
                Shadow = new ShadowSpecOverride { Color = fixedColor },
                Glow = new GlowSpecOverride { Color = fixedColor },
            },
            Wipe = new() { Highlight = new WipeHighlightOverride { Color = fixedColor } },
        };
        var line = CreateLine() with { StyleOverride = lineOverride ? patch : null };
        var project = WithTemplate(CreateProject(line, Duet) with { StyleOverride = lineOverride ? null : patch });

        var style = Resolver(project).ResolveLyrics(line.Id).Style;

        Assert.False(style.ContainsExpressions);
        Assert.Equal(new MaterialSpec.Solid(fixedColor), style.UnsungFill.Material);
        Assert.Equal(new MaterialSpec.Solid(fixedColor), style.SungFill.Material);
        Assert.Equal(fixedColor, style.Shadow!.Color);
        Assert.Equal(fixedColor, style.Glow!.Color);
        Assert.Equal(fixedColor, style.Wipe.Highlight!.Color);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void EffectParametersKeepTemplateColorExpressionsAtTheSameOrLowerLayer(bool branchOverride)
    {
        var patch = new LyricStyleOverride
        {
            Unsung = new()
            {
                Shadow = new ShadowSpecOverride { BlurRadiusPx = 12 },
                Glow = new GlowSpecOverride { Opacity = .25f },
            },
            Wipe = new() { Highlight = new WipeHighlightOverride { Opacity = .75f } },
        };
        var line = CreateLine();
        var project = CreateProject(line, Duet);
        var branch = project.Lyrics.PrimaryBranch!;
        project = branchOverride
            ? project with { Lyrics = project.Lyrics.ReplaceBranch(branch with { StyleOverride = patch }) }
            : project with { StyleOverride = patch };
        var resolver = Resolver(WithTemplate(project));

        var inherited = resolver.ResolveTarget(project.Lyrics.PrimaryBranch).Definition;
        Assert.Equal(PerformerColor, inherited.Shadow!.ColorExpression);
        Assert.Equal(PerformerColor, inherited.Glow!.ColorExpression);
        Assert.Equal(PerformerColor, inherited.Wipe.Highlight!.ColorExpression);
        var style = resolver.ResolveLyrics(line.Id).Style;
        Assert.Equal((FirstColor, 12f), (style.Shadow!.Color, style.Shadow.BlurRadiusPx));
        Assert.Equal((FirstColor, .25f), (style.Glow!.Color, style.Glow.Opacity));
        Assert.Equal((FirstColor, .75f), (style.Wipe.Highlight!.Color, style.Wipe.Highlight.Opacity));
    }

    [Theory]
    [InlineData(GradientKind.Linear)]
    [InlineData(GradientKind.Radial)]
    public void SamplerRequiresEvaluatedPerformerStops(GradientKind kind)
    {
        var gradient = new GradientSpec
        {
            Kind = kind,
            StopsExpression = StyleExpression.Parse("softStops(performer.colors ?? [#fff])", StyleExpressionResultKind.Stops),
        };

        Assert.True(gradient.IsValid);
        Assert.True(GradientSupport.IsSupported(gradient));
        Assert.Empty(gradient.Stops);
        AssertUnevaluated(() => GradientSampler.Sample(gradient, .5));
        AssertUnevaluated(() => GradientSampler.SampleAt(gradient, .5, .5));
        AssertUnevaluated(() => GradientSampler.SampleBetween(gradient, 0, .5));
        AssertUnevaluated(() => GradientSampler.HasHardEdges(gradient));

        var style = GradientStyle(gradient).EvaluateExpressions([RgbaColor.Black, RgbaColor.White]);
        var evaluated = Assert.IsType<MaterialSpec.Gradient>(style.UnsungFill.Material).Value;
        Assert.Null(evaluated.StopsExpression);
        Assert.Equal([new GradientStop(0, RgbaColor.Black), new GradientStop(1, RgbaColor.White)], evaluated.Stops.ToArray());
        var midpoint = new RgbaColor(188, 188, 188);
        if (kind == GradientKind.Linear)
            Assert.Equal(midpoint, GradientSampler.Sample(evaluated, .5));
        else
            Assert.Throws<NotSupportedException>(() => GradientSampler.Sample(evaluated, .5));
        double x = kind == GradientKind.Linear ? .5 : .75;
        Assert.Equal(midpoint, GradientSampler.SampleAt(evaluated, x, .5));
        Assert.Equal(midpoint, GradientSampler.SampleBetween(evaluated, 0, .5));
        Assert.False(GradientSampler.HasHardEdges(evaluated));
    }

    private static void AssertUnevaluated(Action sample)
    {
        var exception = Assert.Throws<InvalidOperationException>(sample);
        Assert.Contains("尚未求值的色标表达式", exception.Message);
        Assert.Contains("先完成表达式求值", exception.Message);
    }

    [Fact]
    public void SampleBetweenValidatesGradientBeforeStopIndex()
    {
        var gradient = new GradientSpec { StopsExpression = PerformerStops };
        var invalid = gradient with { AngleDegrees = double.NaN };
        Assert.Throws<ArgumentNullException>("gradient", () => GradientSampler.SampleBetween(null!, -1, .5));
        Assert.Throws<ArgumentException>("gradient", () => GradientSampler.SampleBetween(invalid, -1, .5));
        AssertUnevaluated(() => GradientSampler.SampleBetween(gradient, -1, double.NaN));

        var evaluated = GradientSpec.Create([new(0, FirstColor), new(1, SecondColor)]);
        Assert.Throws<ArgumentOutOfRangeException>("leftIndex", () => GradientSampler.SampleBetween(evaluated, int.MaxValue, .5));
    }

    [Theory]
    [InlineData("hardStops")]
    [InlineData("softStops")]
    public void AllIdenticalStopsCollapseFillAndShadowToExactRgba(string function)
    {
        var gradient = ExpressionGradient(function);
        var style = GradientStyle(gradient);

        foreach (RgbaColor[] performers in new RgbaColor[][] { [FirstColor], [FirstColor, FirstColor] })
        {
            var resolved = style.EvaluateExpressions(performers);
            Assert.Equal(new MaterialSpec.Solid(FirstColor), resolved.UnsungFill.Material);
            Assert.Equal(style.Shadow! with { Color = FirstColor, Gradient = null }, resolved.Shadow);
            Assert.False(resolved.ContainsExpressions);
        }
    }

    [Theory]
    [InlineData("hardStops", true)]
    [InlineData("hardStops", false)]
    [InlineData("softStops", true)]
    [InlineData("softStops", false)]
    public void DistinctStopsKeepGradientAndAllItsGeometry(string function, bool alphaOnly)
    {
        var gradient = ExpressionGradient(function);
        var style = GradientStyle(gradient);
        RgbaColor second = alphaOnly ? new(FirstColor.Red, FirstColor.Green, FirstColor.Blue, 181) : SecondColor;
        ImmutableArray<GradientStop> expectedStops = function == "hardStops"
            ? [new(0, FirstColor), new(.5, FirstColor), new(.5, second), new(1, second)]
            : [new(0, FirstColor), new(1, second)];

        var resolved = style.EvaluateExpressions([FirstColor, second]);

        var expected = gradient with { StopsExpression = null, Stops = expectedStops };
        Assert.Equal(expected, Assert.IsType<MaterialSpec.Gradient>(resolved.UnsungFill.Material).Value);
        Assert.Equal(style.Shadow! with { Gradient = expected }, resolved.Shadow);
        Assert.True(resolved.IsValid);
        Assert.False(resolved.ContainsExpressions);
    }

    [Fact]
    public void EvaluationFailureFallsBackPerSlotAndKeepsTheDefinitionAndSources()
    {
        var line = CreateLine();
        var expression = StyleExpression.Parse("lighten(#112233, 1 / (2 - performer.count))", StyleExpressionResultKind.Color);
        var material = new MaterialSpec.ColorExpression(expression);
        var layers = StrokeLayers.Create([new() { WidthPx = 1 }, new() { WidthPx = 2, Material = material }]);
        var project = CreateProject(line, Duet) with { StyleOverride = new()
        {
            UnsungStrokes = layers, SungFill = new FillSpecOverride() { Material = material },
            UnsungFill = new FillSpecOverride { Material = new MaterialSpec.ColorExpression(PerformerColor) },
        } };
        var resolver = Resolver(project);
        var result = resolver.ResolveLyrics(line.Id);
        Assert.Equal(material, result.Definition.Unsung.Strokes[1].Material);
        Assert.Equal(new MaterialSpec.Solid(FirstColor), result.Style.Unsung.Fill.Material);
        Assert.Equal(new MaterialSpec.Solid(RgbaColor.White), result.Style.Unsung.Strokes[1].Material);
        Assert.False(result.Style.ContainsExpressions);
        Assert.Equal(["unsung.strokes[1].material", "sung.fill"], result.EvaluationDiagnostics.Select(d => d.PropertyPath));
        Assert.All(result.EvaluationDiagnostics, d =>
        {
            Assert.Equal("NonFiniteNumber", d.Code);
            Assert.Equal("styleOverride", result.Sources[d.Property]);
        });
        var mark = resolver.ResolveMark(result.Definition, "mark", null, "mark", [], project.Lyrics.PrimaryBranch!.Id);
        Assert.Equal(result.Style, mark.Style);
        Assert.Equal(result.EvaluationDiagnostics.ToArray(), mark.EvaluationDiagnostics.ToArray());
    }

    private static ImmutableArray<string>? Ids(Assignment assignment) => assignment switch
    {
        Assignment.Empty => ImmutableArray<string>.Empty,
        Assignment.Duet => Duet,
        _ => null,
    };

    private static LyricLine CreateLine() => LyricLine.Create("line", "歌", new(0, 1_000_000), TimingStatus.Confirmed,
        [LyricToken.Create("token", "歌", new(0, 1_000_000), TimingStatus.Confirmed)]);

    private static Project CreateProject(LyricLine line, ImmutableArray<string>? branchIds = null)
    {
        var lyrics = LyricsDocument.Create([line]);
        lyrics = lyrics.ReplaceBranch(lyrics.PrimaryBranch! with { PerformerIds = branchIds });
        return Project.Create("Performer styles", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 2_000_000), lyrics)
            with { Performers = [PerformerDefinition.Create("p1", "First", FirstColor), PerformerDefinition.Create("p2", "Second", SecondColor)] };
    }

    private static Project WithTemplate(Project project)
    {
        var style = LyricStyle.Default with
        {
            UnsungFill = new() { Material = new MaterialSpec.ColorExpression(PerformerColor) },
            SungFill = new() { Material = new MaterialSpec.Gradient(new() { StopsExpression = PerformerStops }) },
            Shadow = new() { ColorExpression = PerformerColor, BlurRadiusPx = 3 },
            Glow = new() { ColorExpression = PerformerColor, BlurRadiusPx = 4 },
            Wipe = new() { Highlight = new() { ColorExpression = PerformerColor } },
        };
        var template = StyleTemplate.Create("performer", "Performer", StyleTemplateKind.Composite, style,
            [LyricStyleProperty.UnsungFill, LyricStyleProperty.SungFill, LyricStyleProperty.UnsungShadow,
                LyricStyleProperty.UnsungGlow, LyricStyleProperty.WipeHighlight]);
        Assert.True(PresetApplicationsEditor.TryApply(project, template, [new(ProjectEffectBindingKind.Project)], null,
            out var result, out var reason), reason);
        return result;
    }

    private static GradientSpec ExpressionGradient(string function) => new()
    {
        StopsExpression = StyleExpression.Parse($"{function}(performer.colors ?? [#FFFFFF])", StyleExpressionResultKind.Stops),
        Kind = GradientKind.Radial, AngleDegrees = 59, CenterX = .31, CenterY = .64, RadiusX = .73, RadiusY = .27,
        CoordinateSpace = GradientCoordinateSpace.Glyph, ColorSpace = GradientColorSpace.Oklch, HuePath = GradientHuePath.Longer,
    };

    private static LyricStyle GradientStyle(GradientSpec gradient) => LyricStyle.Default with
    {
        UnsungFill = new() { Material = new MaterialSpec.Gradient(gradient) },
        Shadow = new() { Gradient = gradient, BlurRadiusPx = 5, DistancePx = 3, AngleDegrees = 23, SpreadPx = 2, Opacity = .75f },
    };

    private static PresetStyleResolver Resolver(Project project) => new(project.StyleOverride, project.Lyrics,
        project.PresetApplications, project.LyricPresentation, project.Performers);

    private static void AssertIssue(ValidationReport report, DiagnosticCode code, IssueSeverity severity, string location)
        => Assert.Single(report.Issues, issue => issue.Code == code && issue.Severity == severity && issue.Location == location);
}
