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
    public void 槽位按真实目标后写覆盖且零权重只撤回当前实例的贡献()
    {
        using var renderer = new SkiaRenderPipeline();
        var basis = Adjacent(renderer, false).PreparedFrame!;
        var token = Assert.Single(basis.FinalGeometry);
        GlowValue value = new(ColorRgba.White);
        PreparedTransientGlow Slot(string instance, TextTarget target, double weight)
            => new(new(instance), "hash", null, target, TextState.Unsung, value, weight, false, "entry");
        var frame = basis.WithTransientStyles([
            Slot("a", token.WithRuby, .25), Slot("b", token.BaseOnly, .5), Slot("a", token.BaseOnly, .75),
        ], []);
        Assert.Equal([.5, .75], frame.GetTransientGlows(token.BaseOnly).Select(item => item.Write.Weight));
        Assert.Equal(.25, Assert.Single(frame.GetTransientGlows(token.WithRuby)).Write.Weight);
        var withdrawn = frame.WithTransientStyles(frame.TransientGlows.Add(Slot("a", token.BaseOnly, 0)), []);
        Assert.Equal("b", Assert.Single(withdrawn.GetTransientGlows(token.BaseOnly)).InstanceId.Value);
    }

    [Fact]
    public void 叠加装饰只出现在对应颜色部件且覆盖蒙版保持原样()
    {
        using var renderer = new SkiaRenderPipeline();
        var basis = Adjacent(renderer, false);
        var frame = basis.PreparedFrame!;
        var token = Assert.Single(frame.FinalGeometry).WithRuby;
        var decorated = basis with { PreparedFrame = frame.WithTransientStyles(
            [new(new("red"), "hash", null, token, TextState.Unsung, new(ColorRgba.White), .5, false)],
            [new(new("shadow"), "hash", null, token, TextState.Unsung, new(ColorRgba.Black, 1, 0, 24, 3), .8)]) };
        Assert.Equal(Part(renderer, basis, SceneColorPart.BaseFill), Part(renderer, decorated, SceneColorPart.BaseFill));
        Assert.Contains(Part(renderer, decorated, SceneColorPart.BaseShadow), value => value != 0);
        var target = new SceneCaptureTarget.Line(new(new("row"), token.BindingId));
        foreach (var source in new[] { GraphInputSource.GlyphCoverage, GraphInputSource.TargetColor })
        {
            byte[] Capture(RenderRequest request)
            {
                using var layer = renderer.CaptureSceneTarget(request, target,
                    new(true, true, false, false, SceneCaptureRegion.FillAndStroke, false),
                    source, new(0, 0, 640, 360), GraphExecutionBudget.Default);
                return SkiaTestReadback.Pixels(layer.Image);
            }
            Assert.Equal(Capture(basis), Capture(decorated));
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 独立光晕按线性预乘像素叠加或交叉淡化(bool crossFade)
    {
        using var renderer = new SkiaRenderPipeline();
        var basis = Adjacent(renderer, false);
        var frame = basis.PreparedFrame!;
        var token = Assert.Single(frame.FinalGeometry).WithRuby;
        GlowValue red = new(new(1, 0, 0, .7), 1, 4, 3);
        byte[] Apply(double weight, bool fade) => Part(renderer, basis with
        {
            PreparedFrame = frame.WithTransientStyles([new(new("red"), "hash", null, token,
                TextState.Unsung, red, weight, fade)], []),
        });
        var blue = Part(renderer, basis);
        var light = Apply(1, true);
        const double weight = .37;
        var mixed = Apply(weight, crossFade);
        int overlap = 0;
        for (int i = 0; i < mixed.Length; i += 4)
        {
            if (blue[i + 3] > 20 && light[i + 3] > 20) overlap++;
            double remainder = 1 - weight * (crossFade ? 1 : light[i + 3] / 255d);
            for (int c = 0; c < 4; ++c)
                Assert.InRange(Math.Abs(mixed[i + c] - (weight * light[i + c] + remainder * blue[i + c])), 0, 2);
        }
        Assert.True(overlap > 100);
    }

    [Theory]
    [InlineData(false, 0)]
    [InlineData(false, .00001)]
    [InlineData(true, .00001)]
    public void 分区不改变共享轮廓和最终线性光(bool split, double shift)
    {
        using var renderer = new SkiaRenderPipeline();
        var basis = Adjacent(renderer, split);
        var frame = basis.PreparedFrame!;
        var cluster = frame.FinalGeometry[0].Clusters[0].Target;
        var moved = basis with { PreparedFrame = frame.WithTextPartitions([], [], [new(cluster, Affine2.Translation(shift, 0))]) };
        byte[] whole = Part(renderer, basis);
        byte[] partitioned = Part(renderer, moved);
        Assert.Equal(whole, partitioned);
        Assert.Equal(Part(renderer, basis, SceneColorPart.BaseFill), Part(renderer, moved, SceneColorPart.BaseFill));
        using var direct = renderer.Render(basis);
        using var actual = renderer.Render(moved);
        Assert.Equal(direct.Pixels.ToArray(), actual.Pixels.ToArray());
    }

    [Fact]
    public void 单独修改邻字填充不改变继承的行光轮廓()
    {
        using var renderer = new SkiaRenderPipeline();
        var basis = Adjacent(renderer, true);
        var frame = basis.PreparedFrame!;
        var fill = StyleUpdate.Both(new(fill: MaterialValue.Solid(new(1, 0, 0, 1))));
        var changed = basis with { PreparedFrame = new(basis.Project, basis.TimeUs, OutputMode.Transparent, frame.Target,
            frame.Scene, [], [new(frame.FinalGeometry[0].WithRuby, fill)]) };
        Assert.NotEqual(Part(renderer, basis, SceneColorPart.BaseFill), Part(renderer, changed, SceneColorPart.BaseFill));
        Assert.Equal(Part(renderer, basis), Part(renderer, changed));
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
