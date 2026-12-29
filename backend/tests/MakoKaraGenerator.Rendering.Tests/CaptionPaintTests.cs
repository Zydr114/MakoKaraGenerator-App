using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using F = MakoKaraGenerator.Rendering.Tests.V2DirectAndMaterialPackageFixture;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class CaptionPaintTests
{
    private static ProjectSnapshot Example(bool? staticOnTop = null)
    {
        var project = Project.Create("文字捕获", new() { CanvasWidth = 640, CanvasHeight = 360, OutputDurationUs = 2_000_000 });
        SceneContainerDefinition block = new()
        {
            Id = "caption",
            StyleOverride = new()
            {
                FontFamilyName = "DejaVu Sans", FontSizePx = 64, UnsungColor = new(255, 0, 0),
                Shadow = null, Stroke = null, Glow = null,
            },
            TextBlock = new()
            {
                Timing = new() { Mode = TextBlockTimeMode.FullDuration },
                Layout = new() { PaddingPx = 10, MainAlign = StackAlignment.Start, CrossAlign = StackAlignment.Start },
                Rows = [new() { Id = "intro", Spans = [
                    new() { Id = "title", Text = "H" },
                    new() { Id = "separator", Text = " ", StyleOverride = new() { FontSizePx = 18 } },
                    new() { Id = "author", Text = "H", StyleOverride = new()
                        { FontSizePx = 26, UnsungColor = new(0, 255, 0), IsBold = true } },
                    new() { Id = "suffix", Text = "H", StyleOverride = new()
                        { FontSizePx = 26, UnsungColor = new(0, 0, 255), IsBold = true } },
                ] }],
            },
        };
        var package = F.Package(direct: true);
        var instance = F.Instance(package, direct: true) with { Binding = new(ProjectEffectBindingKind.Node, block.Id) };
        var tree = project.LyricPresentation;
        var sibling = block with { Id = "still", StyleOverride = block.StyleOverride with { UnsungColor = new(0, 0, 255) } };
        return ProjectSnapshot.FromProject(project with
        {
            LyricPresentation = tree with { Nodes = staticOnTop switch
            {
                false => [.. tree.Nodes, sibling, block],
                true => [.. tree.Nodes, block, sibling],
                _ => [.. tree.Nodes, block],
            } },
            Effects = new([package], [instance]),
        });
    }

    private static (int Left, int Top, int Height) Ink(byte[] pixels, int channel)
    {
        int left = 640, top = 360, bottom = -1;
        for (int i = 0; i < pixels.Length; i += 4)
        {
            if (pixels[i + channel] < 100) continue;
            int y = i / 4 / 640;
            left = Math.Min(left, i / 4 % 640);
            top = Math.Min(top, y);
            bottom = Math.Max(bottom, y);
        }
        Assert.True(bottom >= top);
        return (left, top, bottom - top + 1);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 文字单元移动只作用于对应片段且不改变混排字号或生成已唱覆盖(bool withGraph)
    {
        var snapshot = Example();
        if (!withGraph) snapshot = snapshot with { Effects = ProjectEffects.Empty, EffectInputsFingerprint = null };
        using var renderer = new SkiaRenderPipeline();
        var scene = renderer.GetSceneFrame(snapshot, 500_000);
        var request = RenderRequest.At(snapshot, scene.TimeUs) with { TransparentBackground = true };
        var line = Assert.Single(scene.Lines);
        var target = scene.TokenGeometries.Single(token => token.WithRuby.TokenId.Value == line.Content.Tokens[2].Id).WithRuby;
        PreparedRenderFrame Prepare(params TokenFamilyTransform[] transforms)
            => new(snapshot, scene.TimeUs, OutputMode.Transparent, request.ResolveTarget(), scene, [.. transforms]);
        var before = V2GroupGraphPackageFixture.Pixels(snapshot, Prepare(), renderer);
        var moved = Prepare(new TokenFamilyTransform(target, Affine2.Translation(30, 50)));
        var after = V2GroupGraphPackageFixture.Pixels(snapshot, moved, renderer);
        var red = Ink(before, 2);
        var green = Ink(before, 1);
        var blue = Ink(before, 0);
        Assert.True(red.Height > 2 * green.Height);
        Assert.True(red.Left < green.Left && green.Left < blue.Left);
        Assert.Equal(red, Ink(after, 2));
        Assert.Equal(blue, Ink(after, 0));
        Assert.Equal((green.Left + 30, green.Top + 50, green.Height), Ink(after, 1));

        byte[] Capture(SceneCaptureTarget subject, GraphInputSource source)
        {
            using var surface = renderer.CaptureSceneTarget(request with { PreparedFrame = moved }, subject,
                new(false, true, true, false, SceneCaptureRegion.FillAndStroke), source,
                new(0, 0, 640, 360), GraphExecutionBudget.Default);
            return SkiaTestReadback.Pixels(surface.Image);
        }
        var selected = Capture(new SceneCaptureTarget.Token(target), GraphInputSource.GlyphCoverage);
        Assert.Equal(Ink(after, 1), Ink(selected, 3));
        var whole = new SceneCaptureTarget.Line(Assert.Single(scene.LineGeometries).Target);
        Assert.Equal(Ink(after, 3), Ink(Capture(whole, GraphInputSource.GlyphCoverage), 3));
        Assert.False(Capture(whole, GraphInputSource.SungCoverage).AsSpan().ContainsAnyExcept((byte)0));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void 行效果启用后绘制顺序仍按文本块节点排列(bool staticOnTop)
    {
        var snapshot = Example(staticOnTop);
        using var renderer = new SkiaRenderPipeline();
        var scene = renderer.GetSceneFrame(snapshot, 500_000);
        var prepared = new PreparedRenderFrame(snapshot, scene.TimeUs, OutputMode.Transparent,
            RenderTarget.FromComposition(snapshot.Composition), scene, []);
        string[] expectedOrder = staticOnTop ? ["caption", "still"] : ["still", "caption"];
        Assert.Equal(expectedOrder, scene.Lines.Select(line => line.ParentId));
        Assert.All(scene.Lines, line => Assert.Null(line.Content.Lyric));
        var pixels = V2GroupGraphPackageFixture.Pixels(snapshot, prepared, renderer);
        // 两块完全重叠，首字只有动态块为红色，按显示顺序决定是否存在纯红色墨迹。
        Assert.Equal(!staticOnTop, Enumerable.Range(0, pixels.Length / 4).Any(i => pixels[i * 4 + 2] > 240));
    }
}
