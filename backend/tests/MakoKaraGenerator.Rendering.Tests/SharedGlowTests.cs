using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class SharedGlowTests
{
    private static RenderRequest Adjacent(SkiaRenderPipeline renderer, bool split, long time = 500_000)
    {
        var line = LyricLine.Create("row", "MM", new(0, 4_000_000), TimingStatus.Edited, split
            ? [LyricToken.Create("a", "M", new(1_000_000, 2_000_000), TimingStatus.Edited),
               LyricToken.Create("b", "M", new(2_000_000, 3_000_000), TimingStatus.Edited)]
            : [LyricToken.Create("a", "MM", new(1_000_000, 3_000_000), TimingStatus.Edited)]);
        var project = Project.Create("adjacent", Composition.Create(640, 360, FrameRate.Fps30), LyricsDocument.Create([line]),
            styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
            {
                FontFamilyName = "DejaVu Sans", FontSizePx = 110, UnsungColor = RgbaColor.White, SungColor = RgbaColor.White,
                Stroke = null, Shadow = null, Glow = GlowSpec.Create(new(0, 0, 255), 1, 14, 6),
            }));
        var snapshot = ProjectSnapshot.FromProject(project);
        var scene = renderer.GetSceneFrame(snapshot, time);
        return RenderRequest.At(snapshot, time) with { TransparentBackground = true,
            PreparedFrame = new(snapshot, time, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition), scene, [], []) };
    }

    private static byte[] Part(SkiaRenderPipeline renderer, RenderRequest request, SceneColorPart part = SceneColorPart.BaseGlow)
    {
        var target = new SceneCaptureTarget.Line(new(new("row"), new(request.PreparedFrame!.Scene.Lines[0].BindingId!)));
        using var captured = renderer.CaptureSceneColorPart(request, target, part, new(0, 0, 640, 360), GraphExecutionBudget.Default);
        Assert.Equal(SKColorType.RgbaF16, captured.Surface.Image.ColorType);
        return SkiaTestReadback.Pixels(captured.Surface.Image, linear: true);
    }

    [Fact]
    public void 旧包零强度覆盖停止写入才恢复基础光()
    {
        using var renderer = new SkiaRenderPipeline();
        var before = Adjacent(renderer, false, 518_399);
        var frame = before.PreparedFrame!;
        var token = Assert.Single(frame.FinalGeometry).WithRuby;
        var off = StyleUpdate.Both(new(glow: new(new GlowValue(new(0, 0, 1, 1), 0, 14, 6))));
        var overwritten = before with { PreparedFrame = new(before.Project, before.TimeUs, OutputMode.Transparent, frame.Target,
            frame.Scene, [], [new(token, off)]) };
        Assert.DoesNotContain(Part(renderer, overwritten), value => value != 0);
        var boundary = Adjacent(renderer, false, 518_400);
        var after = Adjacent(renderer, false, 518_401);
        Assert.Contains(Part(renderer, boundary), value => value > 0);
        Assert.Equal(Part(renderer, before), Part(renderer, after));
        Assert.Equal(Part(renderer, overwritten, SceneColorPart.BaseFill), Part(renderer, boundary, SceneColorPart.BaseFill));
    }
}
