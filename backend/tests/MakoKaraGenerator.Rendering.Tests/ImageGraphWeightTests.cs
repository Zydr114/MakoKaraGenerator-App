using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class ImageGraphCompositionChainTests
{
    [Theory]
    [InlineData(0, 128)]
    [InlineData(.5, 96)]
    [InlineData(1, 64)]
    public void 图权重只混合本级线性颜色与上游输入(double weight, int expected)
    {
        using var source = new Surface(SKColors.Red);
        using var graph = Graph(amount: .5);
        using var budget = new ImageSurfaceBudgetSession();
        using var resources = budget.BeginFrame();
        using (var first = graph.Execute(Frame(), Inputs(source.Value), resources))
        using (var second = graph.ExecuteWeighted(Frame(), Inputs(first.Output), resources, weight, () => first.Output, default))
        {
            var pixel = Pixel(second.Output);
            Assert.InRange((int)pixel[2], expected - 1, expected + 1);
            Assert.Equal(pixel[2], pixel[3]);
            if (weight == 0) Assert.Same(first.Output, second.Output);
        }
        Assert.Equal(0, resources.Usage.ActiveSurfaces);
    }

    [Fact]
    public void 两路取并集且框外按透明混合()
    {
        using var left = new Surface(SKColors.Red, bounds: new(0, 0, 8, 16));
        using var right = new Surface(SKColors.Blue, bounds: new(8, 0, 16, 16));
        using var graph = Graph();
        using var budget = new ImageSurfaceBudgetSession();
        using var resources = budget.BeginFrame();
        using var result = graph.ExecuteWeighted(Frame(), Inputs(right.Value), resources, .5, () => left.Value, default);
        Assert.Equal(new GraphRect(0, 0, 16, 16), result.Output.Descriptor.Bounds);
        Assert.Equal(new byte[] { 0, 0, 128, 128 }, Pixel(result.Output, 4));
        Assert.Equal(new byte[] { 128, 0, 0, 128 }, Pixel(result.Output, 12));
    }
}
