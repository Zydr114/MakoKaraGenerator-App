using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using static MakoKaraGenerator.Rendering.Tests.BaseMaterialPackageFixture;
using static MakoKaraGenerator.Rendering.Tests.V2RenderPackageHelper;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class V25DynamicVisualTests
{
    private static readonly string[] LayerIds = ["a", "b", "c", "d", "e"];
    private static ProjectSnapshot ProjectFor(string source, string[] requires, JsonArray outputs)
    {
        var package = CreateControllerContents(source, requires, outputs: outputs);
        return Snapshot(package, [new ProjectEffectInstance
            { Id = "dynamic", Name = "dynamic", PackageId = package.PackageId, Revision = package.Revision, ExportId = "effect" }]);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 动态绘制真实包校验顶点计费颜色与前景层顺序(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var project = ProjectFor("""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record State(Mesh2D Quad) : PreparedEffect;
            public sealed class PackEffect : IPureKaraokeEffect, IPureVisualEffect
            {
                public PreparedEffect Declare(DeclareContext source)
                {
                    var rect = Slice.Horizontal(new(10,10,30,30),1)[0];
                    return new State(Mesh.Grid(rect,1,1,new ColorRgba(1,0,0,1))) { VisualOutputs = [
                        new(new("a"), VisualPrimitiveKind.DynamicPath, VisualLayer.Foreground,5),
                        new(new("b"), VisualPrimitiveKind.Mesh2D, VisualLayer.AboveText,4),
                        new(new("c"), VisualPrimitiveKind.Instances, VisualLayer.BehindText,8),
                        new(new("d"), VisualPrimitiveKind.Polyline, VisualLayer.AboveText,2),
                        new(new("e"), VisualPrimitiveKind.Ribbon, VisualLayer.AboveText,4)] };
                }
                public void Evaluate(in TextFrame f, PreparedEffect d, TextOutput o) {}
                public void EvaluateVisuals(in VisualFrame f, PreparedEffect d, VisualOutput o)
                {
                    Mesh2D quad = ((State)d).Quad;
                    var path = new Path2Builder().MoveTo(new(20,10)).LineTo(new(30,10)).LineTo(new(30,30)).LineTo(new(20,30)).Close().Build();
                    o.DrawPath(new("a"),path, new(0,1,0,1));
                    o.DrawMesh2D(new("b"),quad);
                    o.DrawInstances(new("c"),quad,[Affine2.Translation(30,0),Affine2.Translation(60,0)]);
                    o.DrawPolyline(new("d"),[new(100,20),new(120,20)],6,ColorRgba.White);
                    o.DrawRibbon(new("e"),[new(130,20),new(150,20)],6,ColorRgba.White);
                }
            }
            """, [CapabilityNames.VisualsDynamicPath, CapabilityNames.VisualsMesh2D, CapabilityNames.VisualsInstances,
                CapabilityNames.VisualsPolyline, CapabilityNames.VisualsRibbon, CapabilityNames.VisualsLayersExtended],
            new JsonArray(Output("a","Overlay","canvas",CapabilityNames.VisualsDynamicPath, CapabilityNames.VisualsLayersExtended),
                Output("b","Overlay","canvas",CapabilityNames.VisualsMesh2D),Output("c","Overlay","canvas",CapabilityNames.VisualsInstances),
                Output("d","Overlay","canvas",CapabilityNames.VisualsPolyline), Output("e","Overlay","canvas",CapabilityNames.VisualsRibbon)));
        var compiled = await Compile(project);
        await using var session = await Factory(project, compiled).CreateAsync(project);
        var frame = await Prepare(session, project);
        Assert.Equal(23, frame.OverlayBatches.Sum(batch => batch.ItemCount));
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        using var pixels = renderer.Render(RenderRequest.At(project, frame.TimeUs) with { PreparedFrame = frame, TransparentBackground = true });
        byte[] Pixel(int x) => pixels.PixelMemory.Slice(4 * (20 * 640 + x), 4).ToArray();
        Assert.Equal(new byte[] {0,0,255,255}, Pixel(15));
        Assert.Equal(new byte[] {0,255,0,255}, Pixel(25));
        Assert.Equal(Pixel(15), Pixel(50)); Assert.Equal(Pixel(15), Pixel(80));
        Assert.Equal(new byte[] {255,255,255,255}, Pixel(110)); Assert.Equal(Pixel(110), Pixel(140));
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 组与行插入点按层级排序且中间层位于填充下方(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        string[] requires = [CapabilityNames.VisualsMesh2D, CapabilityNames.VisualsLayersExtended];
        var project = ProjectFor("""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record State : PreparedEffect;
            public sealed class PackEffect : IPureKaraokeEffect, IPureVisualEffect
            {
                public PreparedEffect Declare(DeclareContext source) => new State { VisualOutputs = [
                    new(new("a"), VisualPrimitiveKind.Mesh2D, VisualLayer.AboveGroup,4),
                    new(new("b"), VisualPrimitiveKind.Mesh2D, VisualLayer.AboveLine,4),
                    new(new("c"), VisualPrimitiveKind.Mesh2D, VisualLayer.BetweenStrokeAndFill,4),
                    new(new("d"), VisualPrimitiveKind.Mesh2D, VisualLayer.BehindLine,4),
                    new(new("e"), VisualPrimitiveKind.Mesh2D, VisualLayer.BehindGroup,4)] };
                public void Evaluate(in TextFrame f, PreparedEffect d, TextOutput o) {}
                public void EvaluateVisuals(in VisualFrame f, PreparedEffect d, VisualOutput o)
                {
                    var line = f.FinalGeometry.Lines[0].Target;
                    var group = f.FinalGeometry.Groups[0].Target;
                    var red = new ColorRgba(1,0,0,1);
                    var green = new ColorRgba(0,1,0,1);
                    o.DrawMesh2D(new("a"), Mesh.Grid(new(10,10,30,30),1,1,red), group);
                    o.DrawMesh2D(new("b"), Mesh.Grid(new(10,10,50,30),1,1,green), line);
                    o.DrawMesh2D(new("c"), Mesh.Grid(new(10,10,640,360),1,1,red), line);
                    o.DrawMesh2D(new("d"), Mesh.Grid(new(5,10,90,30),1,1,green), line);
                    o.DrawMesh2D(new("e"), Mesh.Grid(new(0,10,90,30),1,1,red), group);
                }
            }
            """, requires, new JsonArray(LayerIds.Select(id => Output(id,"Overlay","canvas",requires)).ToArray()));
        var compiled = await Compile(project);
        await using var session = await Factory(project, compiled).CreateAsync(project);
        var frame = await Prepare(session, project);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        using var pixels = renderer.Render(RenderRequest.At(project, frame.TimeUs) with { PreparedFrame = frame, TransparentBackground = true });
        byte[] Pixel(int x) => pixels.PixelMemory.Slice(4 * (20 * 640 + x), 4).ToArray();
        Assert.Equal(new byte[] {0,0,255,255}, Pixel(2));
        Assert.Equal(new byte[] {0,255,0,255}, Pixel(7));
        Assert.Equal(Pixel(2), Pixel(20)); Assert.Equal(Pixel(7), Pixel(40)); Assert.Equal(Pixel(2), Pixel(60));
        Assert.Contains(Enumerable.Range(0, 640 * 360), i => pixels.PixelMemory.Span[i * 4] == 255);
    }
}
