using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.StyleExpressions;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class PerformerColorRenderingTests
{
    private static readonly RgbaColor Red = new(255, 0, 0);
    private static readonly RgbaColor Blue = new(0, 0, 255);
    private static readonly RgbaColor Green = new(0, 255, 0);

    [Fact]
    public void SoloHardStopsRenderExactlyLikeAnExplicitSolid()
    {
        RgbaColor soloColor = new(230, 60, 120, 180);
        var project = CreateProject([Line(0, ["a"], onTokens: false)]);
        project = project with { Performers = project.Performers.SetItem(0, project.Performers[0] with { Color = soloColor }) };
        var expression = ApplyTemplate(project, HardStops("#000000"), new MaterialSpec.Solid(soloColor));
        var reference = ApplyTemplate(project, new MaterialSpec.Solid(soloColor), new MaterialSpec.Solid(soloColor));
        using var renderer = new SkiaRenderPipeline();
        using var actual = Render(renderer, ProjectSnapshot.FromProject(expression), 500_000);
        using var expected = Render(renderer, ProjectSnapshot.FromProject(reference), 500_000);

        Assert.Contains(soloColor.Alpha, ReadAlphas(expected));
        Assert.Equal(expected.PixelMemory.ToArray(), actual.PixelMemory.ToArray());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void SharedTemplateRendersSoloDuetAndExplicitEmptyOnLinesOrTokens(bool onTokens)
    {
        var source = CreateProject([
            Line(0, ["a"], onTokens),
            Line(1, ["b"], onTokens),
            Line(2, ["a", "b"], onTokens),
            Line(3, [], onTokens),
        ]);
        var project = ApplyTemplate(source, HardStops("#00FF00"), new MaterialSpec.ColorExpression(
            StyleExpression.Parse("performer.color ?? #FFFFFF", StyleExpressionResultKind.Color)));
        var snapshot = ProjectSnapshot.FromProject(project);
        using var renderer = new SkiaRenderPipeline();

        AssertOnlyOpaqueColor(Red, 500_000);
        AssertOnlyOpaqueColor(Blue, 4_500_000);
        using (var duet = Render(renderer, snapshot, 8_500_000))
        {
            var colors = OpaqueColors(duet);
            Assert.Contains(Red, colors);
            Assert.Contains(Blue, colors);
            Assert.DoesNotContain(Green, colors);
        }
        AssertOnlyOpaqueColor(Green, 12_500_000);

        AssertOnlyOpaqueColor(Red, 2_500_000);
        AssertOnlyOpaqueColor(Blue, 6_500_000);
        AssertOnlyOpaqueColor(Red, 10_500_000);
        AssertOnlyOpaqueColor(RgbaColor.White, 14_500_000);

        void AssertOnlyOpaqueColor(RgbaColor color, long timeUs)
        {
            using var frame = Render(renderer, snapshot, timeUs);
            Assert.Equal(color, Assert.Single(OpaqueColors(frame)));
        }
    }

    private static LyricLine Line(int index, ImmutableArray<string> ids, bool onTokens)
    {
        long start = index * 4_000_000L;
        var first = LyricToken.Create($"line-{index}-first", "日", new(start + 1_000_000, start + 1_500_000), TimingStatus.Edited);
        var second = LyricToken.Create($"line-{index}-second", "日", new(start + 1_500_000, start + 2_000_000), TimingStatus.Edited);
        return LyricLine.Create($"line-{index}", "日日", new(start, start + 3_000_000), TimingStatus.Edited,
            onTokens ? [first with { PerformerIds = ids }, second with { PerformerIds = ids }] : [first, second])
            with { PerformerIds = onTokens ? null : ids };
    }

    private static Project CreateProject(LyricLine[] lines)
    {
        var lyrics = LyricsDocument.Create(lines);
        var project = Project.Create("Performer pixels", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 16_000_000), lyrics,
            styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
            {
                FontFamilyName = TestFonts.Cjk, FontSizePx = 120, Stroke = null, Shadow = null, Glow = null,
            }));
        return project with
        {
            Lyrics = lyrics.ReplaceBranch(lyrics.PrimaryBranch! with { PerformerIds = ["b"] }),
            Performers = [PerformerDefinition.Create("a", "A", Red), PerformerDefinition.Create("b", "B", Blue)],
        };
    }

    private static Project ApplyTemplate(Project project, MaterialSpec unsung, MaterialSpec sung)
    {
        var style = LyricStyle.Default with { UnsungFill = new() { Material = unsung }, SungFill = new() { Material = sung } };
        var template = StyleTemplate.Create("performer", "Performer", StyleTemplateKind.Composite, style,
            [LyricStyleProperty.UnsungFill, LyricStyleProperty.SungFill]);
        Assert.True(PresetApplicationsEditor.TryApply(project, template,
            [new(ProjectEffectBindingKind.Branch, id: project.Lyrics.PrimaryBranch!.Id)], null, out var result, out var reason), reason);
        return result;
    }

    private static MaterialSpec.Gradient HardStops(string fallback) => new(new()
    {
        StopsExpression = StyleExpression.Parse($"hardStops(performer.colors ?? [{fallback}])", StyleExpressionResultKind.Stops),
        CoordinateSpace = GradientCoordinateSpace.Line,
    });

    private static RenderFrame Render(SkiaRenderPipeline renderer, ProjectSnapshot snapshot, long timeUs) =>
        renderer.Render(RenderRequest.At(snapshot, timeUs) with { TransparentBackground = true });

    private static IEnumerable<byte> ReadAlphas(RenderFrame frame)
    {
        for (int i = 3; i < frame.PixelMemory.Length; i += 4)
            yield return frame.PixelMemory.Span[i];
    }

    private static HashSet<RgbaColor> OpaqueColors(RenderFrame frame)
    {
        HashSet<RgbaColor> colors = [];
        for (int y = 0; y < frame.Height; y++)
            for (int x = 0; x < frame.Width; x++)
                if (frame.TryGetPixel(x, y, out var color) && color.Alpha == 255)
                    colors.Add(color);
        return colors;
    }
}
