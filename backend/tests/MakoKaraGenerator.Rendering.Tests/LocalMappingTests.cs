using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class LocalMappingTests
{
    [SkippableTheory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public void 双字实际整形变换后保留逐字UV和首达进度(bool gpu, bool warp)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var pipeline = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        var line = LyricLine.Create("line", "AB", new(0, 5_000_000), TimingStatus.Confirmed,
            [LyricToken.Create("token", "AB", new(1_000_000, 3_000_000), TimingStatus.Confirmed)]);
        var snapshot = ProjectSnapshot.FromProject(Project.Create("local", Composition.Create(640, 360, Core.Time.FrameRate.Fps30, outputDurationUs: 5_000_000),
            LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with { FontFamilyName = TestFonts.LigatureFfi, FontSizePx = 64 })));
        var scene = pipeline.GetSceneFrame(snapshot, 2_000_000);
        var family = Assert.Single(scene.TokenGeometries);
        var frame = new PreparedRenderFrame(snapshot, scene.TimeUs, OutputMode.Transparent,
            RenderTarget.FromComposition(snapshot.Composition), scene, []);
        if (warp)
        {
            var grid = new GridWarp(new(-640, -360, 1280, 720), 1, 1,
                [new(-640, -360), new(1280, -360), new(-640, 720), new(1340, 710)]);
            frame = frame.WithTextWarps([new(new("probe"), "probe", null, family.WithRuby, grid)]);
        }
        else frame = frame.WithTextPartitions([new(family.BaseOnly, new(1, .03, -.03, 1, 17, -9))], [], []);
        var program = MakoShaderPreprocessor.Expand(new("probe.sksl",
            "half4 main(float2 p) { return half4(max(0.0,mako.glyphUV.x), max(0.0,mako.localUV.x), mako.sweepProgress, clamp(mako.glyphLocal.x/128.0, 0.0, 1.0)); }",
            ShaderProgramDefinition.RasterProfile, [], []), ["shader.stdlib.v1", "graph.space.local", "sweep.ink"]);
        var node = new ImageGraphNode.RuntimeShader("probe", "program", ShaderSurfaceKind.Color, [], [],
            new(new GraphExpansion.Literal(0), 0, 0, GraphEdgeMode.Transparent));
        var graph = new ImageGraphDefinition("uv", ImageGraphDefinition.CurrentVersion, [], [],
            [node], GraphReference.Node("probe"), GraphCoordinateSpace.Token, 0, GraphAnchorMode.ColorOnly, GraphCompositeMode.SourceOver);
        using var compiled = CompiledImageGraph.Compile(ImageGraphCompiler.Compile(graph, [], [new("program", program)]), device);
        var context = pipeline.BindObjectCoordinates(RenderRequest.At(snapshot, frame.TimeUs) with { PreparedFrame = frame },
            new(frame.TimeUs, 640, 360, new(0, 0, 640, 360), 1, 1, ParameterValues.Empty, true), compiled.Plan,
            new SceneCaptureTarget.Token(family.WithRuby), null);
        using var result = compiled.Execute(context, new Dictionary<string, SkiaGraphInput>());
        var pixels = SkiaTestReadback.Pixels(result.Output.Image, linear: true);
        var final = Assert.Single(frame.FinalGeometry);
        Assert.Equal(2, final.Clusters.Length);
        foreach (var cluster in final.Clusters)
        {
            var center = cluster.Geometry.InkBounds!.Value.Center;
            var destination = cluster.Geometry.MapPoint(center);
            int i = ((int)destination.Y * 640 + (int)destination.X) * 4;
            Assert.InRange(Math.Abs(pixels[i + 3] / 255d * 128 - cluster.Geometry.InkBounds.Value.Width * .5), 0, 1.5);
            Assert.InRange(pixels[i], (byte)126, (byte)129);
            double expected = (center.X - final.BaseGeometry.AdvanceBounds.Left) / final.BaseGeometry.AdvanceBounds.Width;
            Assert.InRange(Math.Abs(pixels[i + 1] / 255d - expected), 0, .025);
            Assert.InRange(pixels[i + 2], (byte)120, (byte)135);
        }
    }
}
