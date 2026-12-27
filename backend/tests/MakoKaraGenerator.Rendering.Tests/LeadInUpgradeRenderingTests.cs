using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using static MakoKaraGenerator.Rendering.Tests.LeadInRenderingTests;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class LeadInUpgradeRenderingTests
{
    [Theory]
    [InlineData(LeadInShapeKind.Circle)] [InlineData(LeadInShapeKind.RoundedRect)] [InlineData(LeadInShapeKind.Capsule)]
    [InlineData(LeadInShapeKind.Diamond)] [InlineData(LeadInShapeKind.Star)] [InlineData(LeadInShapeKind.MusicNote)]
    [InlineData(LeadInShapeKind.Text)] [InlineData(LeadInShapeKind.CustomSvg)]
    [InlineData(LeadInShapeKind.CustomSvg, LeadInSvgColorMode.OriginalColor)]
    public void EachShapePaintsItsMeasuredCell(LeadInShapeKind kind, LeadInSvgColorMode svgMode = LeadInSvgColorMode.SilhouetteStyle)
    {
        var shape = new LeadInShapeSpec { Kind = kind, Count = 1, SizeMode = LeadInSizeMode.FixedPx, FixedSizePx = 36,
            MarkTexts = kind == LeadInShapeKind.Text ? ["3"] : [], SvgColorMode = svgMode,
            SvgXml = kind == LeadInShapeKind.CustomSvg ? """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="#00ff00"/></svg>""" : null };
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create(style: LeadInStyleSpec.VolumeBars with { Shape = shape }));
        using var renderer = new SkiaRenderPipeline();
        var line = First(renderer, snapshot, 12_000_000);
        var rect = Assert.Single(line.LeadIn!.Geometry!.UnitRects);
        using var pixels = renderer.Render(RenderRequest.At(snapshot, 12_000_000) with { TransparentBackground = true });
        int colored = 0;
        for (double y = rect.Top; y < rect.Bottom; y++)
        for (double x = rect.Left; x < rect.Right; x++)
        {
            var p = Pixel(pixels, line, x, y);
            if (p[3] > 150 && (svgMode == LeadInSvgColorMode.OriginalColor ? p[1] > 2 * p[2] : p[2] > 2 * p[1])) colored++;
        }
        Assert.True(colored > 30, $"{kind}: {colored} pixels");
    }

    [Theory]
    [InlineData(LeadInShapeKind.Text)]
    [InlineData(LeadInShapeKind.Circle)]
    public void 前奏文字与图形渲染所属装载的临时装饰(LeadInShapeKind kind)
    {
        var shape = new LeadInShapeSpec { Kind = kind, Count = 1, SizeMode = LeadInSizeMode.FixedPx,
            FixedSizePx = 32, MarkTexts = kind == LeadInShapeKind.Text ? ["3"] : [] };
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create(style: LeadInStyleSpec.VolumeBars with { Shape = shape }));
        using var renderer = new SkiaRenderPipeline();
        const long time = 12_000_000;
        var scene = renderer.GetSceneFrame(snapshot, time);
        var token = Assert.Single(scene.TokenGeometries, t => LeadInSyntheticTokenId.IsSynthetic(t.WithRuby.TokenId.Value));
        var frame = new PreparedRenderFrame(snapshot, time, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition), scene, []);
        var request = RenderRequest.At(snapshot, time) with { TransparentBackground = true, PreparedFrame = frame };
        using var basis = renderer.Render(request);
        using var glow = renderer.Render(request with { PreparedFrame = frame.WithTransientStyles(
            [new(new("fx"), "hash", null, token.WithRuby, TextState.Sung, new(ColorRgba.White), 1, false)], []) });
        using var shadow = renderer.Render(request with { PreparedFrame = frame.WithTransientStyles([],
            [new(new("fx"), "hash", null, token.BaseOnly, TextState.Sung, new(ColorRgba.Black, 1, 0, 20, 1), 1)]) });
        Assert.NotEqual(basis.PixelMemory.ToArray(), glow.PixelMemory.ToArray());
        Assert.NotEqual(basis.PixelMemory.ToArray(), shadow.PixelMemory.ToArray());
    }

    [Fact]
    public void InlineCountdownTextUsesThreeMeasuredTokensAndExtinguishesInOrder()
    {
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create(style: LeadInStyleSpec.InlineCountdownText));
        using var renderer = new SkiaRenderPipeline();
        var start = First(renderer, snapshot, 9_000_000);
        Assert.Equal(["3", "2", "1"], start.LeadIn!.Units.Select(unit => unit.Text));
        for (int step = 0; step <= 3; step++)
        {
            long time = 9_000_000 + step * 1_000_000;
            var line = First(renderer, snapshot, time);
            Assert.Equal(start.Geometry, line.Geometry);
            using var pixels = renderer.Render(RenderRequest.At(snapshot, time) with { TransparentBackground = true });
            foreach (var unit in start.LeadIn.Units)
            {
                var rect = start.LeadIn.Geometry!.UnitRects[unit.Index];
                bool visible = false;
                for (double y = rect.Top; y < rect.Bottom; y++)
                for (double x = rect.Left; x < rect.Right; x++)
                    visible |= Pixel(pixels, line, x, y)[3] > 128;
                Assert.Equal(unit.Index >= step, visible);
            }
        }
    }

    [Theory]
    [InlineData(false, false)] [InlineData(true, false)] [InlineData(false, true)] [InlineData(true, true)]
    public void WipeAndEraseFollowDirection(bool rtl, bool erase)
    {
        var spec = LeadInStyleSpec.VolumeBars with
        {
            Shape = new() { Kind = LeadInShapeKind.RoundedRect, Count = 1, SizeMode = LeadInSizeMode.FixedPx, FixedSizePx = 42 },
            Animation = new() { FlashCount = 0, Mode = erase ? LeadInAnimationMode.BlinkThenErase : LeadInAnimationMode.BlinkThenWipeFill,
                Direction = rtl ? LeadInDirection.RightToLeft : LeadInDirection.LeftToRight },
        };
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create(style: spec));
        using var renderer = new SkiaRenderPipeline();
        var line = First(renderer, snapshot, 10_500_000);
        var rect = line.LeadIn!.Geometry!.UnitRects[0];
        using var pixels = renderer.Render(RenderRequest.At(snapshot, 10_500_000) with { TransparentBackground = true });
        var passed = Pixel(pixels, line, rect.CenterX + (rtl ? 1 : -1) * rect.Width / 4, rect.CenterY);
        var pending = Pixel(pixels, line, rect.CenterX + (rtl ? -1 : 1) * rect.Width / 4, rect.CenterY);
        Assert.True(pending[0] > 230 && pending[3] > 230);
        Assert.True(erase ? passed[3] == 0 : passed[2] > 230 && passed[0] < 10);
        if (!erase) Assert.Equal(255, Pixel(pixels, line, rect.CenterX, rect.CenterY)[3]);
    }
}
