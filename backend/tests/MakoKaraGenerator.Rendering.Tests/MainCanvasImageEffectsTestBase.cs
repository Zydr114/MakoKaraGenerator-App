using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using SkiaSharp;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Time;
using Fx = MakoKaraGenerator.Scripting;
using ObjectBelowSource = MakoKaraGenerator.Rendering.Skia.SkiaRenderPipeline.ObjectBelowSource;
using ObjectRenderPlan = MakoKaraGenerator.Rendering.Skia.SkiaRenderPipeline.ObjectRenderPlan;
using System.Collections.Immutable;
using System.Text.Json.Nodes;
using System.Security.Cryptography;
using System.Text;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>
/// Shared helpers for MainCanvasImageEffectsTests shards (xUnit class-level parallelism).
/// </summary>
public abstract class MainCanvasImageEffectsTestBase
{
    private protected static readonly GraphRect Bounds = new(0, 0, 640, 360);

    private protected static GraphInputDefinition Input(string id = "target", GraphInputSource source = GraphInputSource.TargetColor, GraphBackgroundRequirement requirement = GraphBackgroundRequirement.None)
        => new(id, source, ShaderSurfaceKind.Color, true, requirement, GraphCoordinateSpace.Canvas);

    private protected static CompiledImageGraph Compile(ImageGraphDefinition definition, GraphExecutionBudget budget)
        => CompiledImageGraph.Compile(ImageGraphCompiler.Compile(definition, [], [], budget));

    private protected static SceneCaptureRecipe GroupWhole => new(true, true, true, true, SceneCaptureRegion.FillAndStroke, true);

    private protected static Fx.ImageEffectTarget.Group GroupRoot(RenderRequest request)
        => new(new(new(request.Project.LyricPresentation.FindProgram("primary")!.RootContainerId)));

    private protected static SkiaRenderPipeline GroupRenderer(SceneImageEffectResources resources, ImageSurfaceBudgetSession budget)
        => new(null, null, budget, resources);

    private protected static CompiledImageGraph GroupIdentity()
        => CompiledImageGraph.Compile(ImageGraphCompiler.Compile(new("identity", ImageGraphDefinition.CurrentVersion,
            [new("color", GraphInputSource.TargetColor, ShaderSurfaceKind.Color, true, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas)],
            [], [], GraphReference.Input("color"), GraphCoordinateSpace.Canvas, 0, GraphAnchorMode.ColorOnly, GraphCompositeMode.SourceOver), [], []));

    /// <param name="expandPx">声明外扩。图按目标实际区域执行（第 12 条），擦除只覆盖目标区域加此外扩。</param>
    private protected static CompiledImageGraph Transparent80(double expandPx = 0)
    {
        var nodeBounds = new GraphNodeBounds(new GraphExpansion.Literal(expandPx), expandPx, 0, GraphEdgeMode.Transparent);
        var color = new ShaderProgramDefinition("transparent.sksl", "half4 main(float2 p) { return half4(0); }", ShaderProgramDefinition.RasterProfile, [], []);
        var mask = new ShaderProgramDefinition("eighty.sksl", "half4 main(float2 p) { return half4(0,0,0,.8); }", ShaderProgramDefinition.RasterProfile, [], []);
        return CompiledImageGraph.Compile(ImageGraphCompiler.Compile(new("transparent80", ImageGraphDefinition.CurrentVersion, [], [],
            [new ImageGraphNode.RuntimeShader("color", "color", ShaderSurfaceKind.Color, [], [], nodeBounds),
                new ImageGraphNode.RuntimeShader("mask", "mask", ShaderSurfaceKind.Coverage, [], [], nodeBounds)],
            GraphReference.Node("color"), GraphCoordinateSpace.Canvas, expandPx, GraphAnchorMode.ColorOnly, GraphCompositeMode.ReplaceCoveredBackdrop,
            GraphReference.Node("mask")), [], [new("color", color), new("mask", mask)]));
    }

    private protected static ProjectSnapshot WithoutRuby(ProjectSnapshot snapshot)
    {
        var branch = snapshot.Lyrics.Branches[0];
        return snapshot with { Lyrics = snapshot.Lyrics.ReplaceBranch(branch with
        {
            Lines = [.. branch.Lines.Select(line => line with { RubyAnnotations = [] })],
        }) };
    }

    private protected static EffectPackageContents OwnedMaterialPackage()
    {
        var original = MixedEffectPackageFixture.Contents(pure: true,
            manifestChange: manifest => manifest["exports"]![0]!["coverageMode"] = "unmasked",
            graphChange: graph =>
            {
                var below = EffectPackageGraphFixture.Input("below", "BackdropBelow"); below.Remove("capture");
                graph["inputs"]!.AsArray().Add(below);
                graph["nodes"]![0]!["children"]!["below"] = "input:below";
                graph["nodes"]![0]!["bounds"]!["maxSampleOffsetPx"] = 160;
            },
            programChange: program => program["children"]!.AsArray().Add(new JsonObject { ["name"] = "below", ["type"] = "color" }),
            shaderSource: "uniform float amount; uniform shader original; uniform shader below; half4 main(float2 p) { return below.eval(p-float2(160,0)); }");
        var manifest = JsonNode.Parse(original.Manifest.AsSpan())!.AsObject();
        manifest["packageVersion"] = EffectPackageProfiles.V2.PackageVersion; manifest["sdkVersion"] = EffectPackageProfiles.V2.SdkVersion;
        manifest["shaderProfile"] = EffectPackageProfiles.V2.ShaderProfile;
        manifest["requires"] = new JsonArray("style.fill", "image.graph");
        manifest["lineExit"] = new JsonObject { ["durationUs"] = 0 }; manifest["emitters"] = new JsonArray();
        return EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), original.Files.Select(file =>
            KeyValuePair.Create(file.Path, (ReadOnlyMemory<byte>)file.Content.ToArray())));
    }

    private protected static readonly Fx.ResourceCatalog OwnedCatalog = new("owned-below-test", "sha256:" + new string('c', 64), [], ["a", "b", "c"], []);

    private protected static RenderRequest OwnedRequest(bool transparent = true)
    {
        var snapshot = Snapshot(false) with { StyleOverride = LyricStyleOverride.FromStyle(Snapshot(false).LyricStyle with { Opacity = 1 }) };
        return Request(snapshot, transparent, time: 3_000_000);
    }

    private protected static PreparedImageEffectBinding OwnedBind(string owner, Fx.ImageEffectTarget target, string graph)
        => new(new(owner), "artifact-" + owner, new(target, OwnedCatalog.GetGraph(graph), Fx.ParameterValues.Empty));

    private protected static SceneImageGraphProgram OwnedProgram(string id, CompiledImageGraph graph)
        => new(OwnedCatalog.GetGraph(id), graph, Whole, Bounds);

    private protected static Fx.DotBatch OwnedDot(string owner, string output, Fx.ColorRgba color, double x = 30, double y = 20)
        => new(new(owner), new(output), Fx.OverlayLayer.BehindText, [new(new(x, y), 8, color)]);

    private protected static (int X, int Y) OwnedLineSpot(RenderRequest request, int index = 0)
        => OwnedSpot(Assert.Single(request.PreparedFrame!.FinalGeometry).BaseGeometry, index);

    private protected static byte[] OwnedStripe(RenderFrame frame, (int X, int Y) spot) => OwnedPixel(frame, spot.X + 4, spot.Y + 8);

    private protected static void OwnedStripeNear(RenderFrame frame, (int X, int Y) spot, byte blue, byte green, byte red, byte alpha)
        => OwnedPixelNear(frame, spot.X + 4, spot.Y + 8, blue, green, red, alpha);

    /// <summary>探针条位置：目标墨迹框内左上部第 index 条（每条宽 12、高 16，横向间隔 16）。</summary>
    private protected static (int X, int Y) OwnedSpot(Fx.GeometrySample geometry, int index = 0)
    {
        var corners = geometry.WorldInkCorners;
        return ((int)Math.Ceiling(corners.Min(point => point.X)) + 2 + 16 * index, (int)Math.Ceiling(corners.Min(point => point.Y)) + 2);
    }

    private protected static void OwnedPixelNear(RenderFrame frame, int x, int y, byte blue, byte green, byte red, byte alpha, int tolerance = 2)
        => Close([blue, green, red, alpha], OwnedPixel(frame, x, y), tolerance);

    private protected static CompiledImageGraph OwnedProbe(string id, int stripe, int sampleX = 30, int sampleY = 20, ISkiaRenderDevice? device = null)
        => OwnedProbe(id, (stripe, 12), sampleX, sampleY, device);
    private protected static CompiledImageGraph OwnedProbe(string id, (int X, int Y) stripe, int sampleX = 30, int sampleY = 20, ISkiaRenderDevice? device = null)
    {
        string region = $"p.x>={stripe.X} && p.x<{stripe.X + 12} && p.y>={stripe.Y} && p.y<{stripe.Y + 16}";
        var color = new ShaderProgramDefinition(id + ".sksl", "uniform shader color; uniform shader below; half4 main(float2 p) { return " + region
            + $" ? below.eval(float2({sampleX}.5,{sampleY}.5)) : color.eval(p); }}", ShaderProgramDefinition.RasterProfile, [],
            [new("color", ShaderSurfaceKind.Color), new("below", ShaderSurfaceKind.Color)]);
        var coverage = new ShaderProgramDefinition(id + "-mask.sksl", "half4 main(float2 p) { return half4(0,0,0,(" + region + ") ? 1 : 0); }",
            ShaderProgramDefinition.RasterProfile, [], []);
        var nodeBounds = new GraphNodeBounds(new GraphExpansion.Literal(0), 0, 1024, GraphEdgeMode.Transparent);
        var definition = new ImageGraphDefinition(id, ImageGraphDefinition.CurrentVersion,
            [new("color", GraphInputSource.TargetColor, ShaderSurfaceKind.Color, true, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas),
                new("below", GraphInputSource.BackdropBelow, ShaderSurfaceKind.Color, true, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas)], [],
            [new ImageGraphNode.RuntimeShader("out", "color", ShaderSurfaceKind.Color, [], [new("color", GraphReference.Input("color")), new("below", GraphReference.Input("below"))], nodeBounds),
                new ImageGraphNode.RuntimeShader("mask", "mask", ShaderSurfaceKind.Coverage, [], [], nodeBounds)],
            GraphReference.Node("out"), GraphCoordinateSpace.Canvas, 0, GraphAnchorMode.ColorOnly, GraphCompositeMode.ReplaceCoveredBackdrop, GraphReference.Node("mask"));
        var compiled = ImageGraphCompiler.Compile(definition, [], [new("color", color), new("mask", coverage)], new GraphExecutionBudget { MaximumExpandPx = 1024 });
        return device is null ? CompiledImageGraph.Compile(compiled) : CompiledImageGraph.Compile(compiled, device);
    }

    private protected static SKPath OwnedInkRegion(Fx.GeometrySample geometry)
    {
        Assert.Null(geometry.Mapping); // These fixtures use affine geometry only.
        var corners = geometry.WorldInkCorners; Assert.Equal(4, corners.Length);
        SKPath path = new(); path.MoveTo((float)corners[0].X, (float)corners[0].Y);
        foreach (var corner in corners.Skip(1)) path.LineTo((float)corner.X, (float)corner.Y);
        path.Close(); return path;
    }

    private protected static byte[] OwnedPixel(RenderFrame frame, int x, int y)
    {
        int offset = checked((y * frame.Target.PixelWidth + x) * 4);
        return frame.Pixels.Slice(offset, 4).ToArray();
    }

    private protected sealed class Owned(params IDisposable[] values) : IDisposable
    {
        public void Dispose() { foreach (var value in values) value.Dispose(); }
    }

    private protected static readonly Fx.ResourceCatalog Catalog = new("canvas-test", "sha256:" + new string('b', 64), [], ["first", "last"], []);

    private protected static readonly SceneCaptureRecipe Fill = new(false, false, false, false, SceneCaptureRegion.Fill);

    private protected static readonly SceneCaptureRecipe Whole = new(true, true, true, false, SceneCaptureRegion.FillAndStroke);

    private protected static readonly SceneColorPart[] Order = [SceneColorPart.BaseShadow, SceneColorPart.BaseStroke, SceneColorPart.BaseFill, SceneColorPart.RubyShadow, SceneColorPart.RubyStroke, SceneColorPart.RubyFill];

    private protected static ProjectSnapshot Snapshot(bool decorated = true, bool secondToken = false) => ProjectSnapshot.FromProject(Project.Create("主画布", Composition.Create(640, 360, Core.Time.FrameRate.Fps30, new(25, 40, 60), 5_000_000),
        LyricsDocument.Create([LyricLine.Create("line", secondToken ? "歌詞" : "歌", new(0, 5_000_000), TimingStatus.Edited,
            secondToken ? [LyricToken.Create("token", "歌", new(0, 2_000_000), TimingStatus.Edited), LyricToken.Create("token-2", "詞", new(2_000_000, 4_000_000), TimingStatus.Edited)]
                : [LyricToken.Create("token", "歌", new(0, 4_000_000), TimingStatus.Edited)]) with { RubyAnnotations = [RubyAnnotation.Create("ruby", "token", "か")] }]),
        styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with { FontFamilyName = "Noto Sans CJK SC", FontSizePx = 64, UnsungColor = new(0, 0, 240, 180), SungColor = new(0, 0, 255, 200), Opacity = .7f,
            Stroke = decorated ? StrokeSpec.Create(new(0, 240, 0, 180), 4) : null, Shadow = decorated ? ShadowSpec.Create(new(240, 0, 0, 160), angleDegrees: 36.86989765, distancePx: 10, blurRadiusPx: 2) : null })));

    private protected static RenderRequest Request(ProjectSnapshot snapshot, bool transparent = true, int width = 640, int height = 360, long time = 1_000_000)
    {
        using var measure = new SkiaRenderPipeline(); var scene = measure.GetSceneFrame(snapshot, time);
        var target = new RenderTarget { PixelWidth = width, PixelHeight = height };
        var prepared = new PreparedRenderFrame(snapshot, time, transparent ? Fx.OutputMode.Transparent : Fx.OutputMode.Opaque, target, scene, []);
        return RenderRequest.At(snapshot, time) with { PreparedFrame = prepared, Target = target, TransparentBackground = transparent };
    }

    private protected static Fx.ImageEffectTarget.Line Line(RenderRequest request) => new(Assert.Single(request.PreparedFrame!.FinalLineGeometry).Target);

    private protected static PreparedImageEffectBinding Bind(string id, Fx.ImageEffectTarget target, string graph = "first")
        => new(new(id), "artifact-" + id, new(target, Catalog.GetGraph(graph), Fx.ParameterValues.Empty));

    private protected static SceneImageGraphProgram Program(string graph, CompiledImageGraph compiled, SceneCaptureRecipe? recipe = null)
        => new(Catalog.GetGraph(graph), compiled, recipe ?? Whole, Bounds);

    private protected static RenderRequest Bindings(RenderRequest request, params PreparedImageEffectBinding[] bindings)
        => request with { PreparedFrame = request.PreparedFrame!.WithImageEffects([.. bindings]) };

    private protected static CompiledImageGraph Tint(string id, string expression = "half4(c.rgb*.5,c.a)")
    {
        var shader = new ShaderProgramDefinition(id + ".sksl", "uniform shader color; half4 main(float2 p) { half4 c=color.eval(p); return " + expression + "; }",
            ShaderProgramDefinition.RasterProfile, [], [new("color", ShaderSurfaceKind.Color)]);
        var graph = new ImageGraphDefinition(id, ImageGraphDefinition.CurrentVersion,
            [new("color", GraphInputSource.TargetColor, ShaderSurfaceKind.Color, true, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas)], [],
            [new ImageGraphNode.RuntimeShader("out", id, ShaderSurfaceKind.Color, [], [new("color", GraphReference.Input("color"))], new(new GraphExpansion.Literal(0), 0, 0, GraphEdgeMode.Transparent))],
            GraphReference.Node("out"), GraphCoordinateSpace.Canvas, 0, GraphAnchorMode.ColorOnly, GraphCompositeMode.SourceOver);
        return CompiledImageGraph.Compile(ImageGraphCompiler.Compile(graph, [], [new(id, shader)]));
    }

    private protected static byte[] Pixels(SKImage image) { using var bitmap = SKBitmap.FromImage(image); return bitmap.Bytes; }

    private protected static void Close(byte[] expected, byte[] actual, int tolerance = 2)
    { Assert.Equal(expected.Length, actual.Length); for (int i = 0; i < actual.Length; i++) Assert.True(Math.Abs(expected[i] - actual[i]) <= tolerance, $"字节 {i}: {expected[i]} != {actual[i]}"); }

    private protected static byte[] ExpectedParts(RenderRequest request, SceneCaptureRecipe recipe, CompiledImageGraph graph)
    {
        using var capture = new SkiaRenderPipeline(); var line = new SceneCaptureTarget.Line(Line(request).Target);
        List<SceneColorPartResult> parts = [];
        try
        {
            foreach (var part in Order) parts.Add(capture.CaptureSceneColorPart(request, line, part, Bounds, graph.Plan.Budget));
            var selected = parts.Where(part => (part.Part is SceneColorPart.BaseFill || recipe.IncludeRuby && part.Part == SceneColorPart.RubyFill)
                || recipe.IncludeStroke && (part.Part == SceneColorPart.BaseStroke || recipe.IncludeRuby && part.Part == SceneColorPart.RubyStroke)
                || recipe.IncludeShadow && (part.Part == SceneColorPart.BaseShadow || recipe.IncludeRuby && part.Part == SceneColorPart.RubyShadow)).ToArray();
            using var input = capture.AssembleSceneColorParts(request, selected, Bounds, graph.Plan.Budget);
            using var result = graph.Execute(new(request.TimeUs, 640, 360, Bounds, request.ResolveTarget().PixelWidth / 640d, request.ResolveTarget().PixelHeight / 360d, Fx.ParameterValues.Empty, request.TransparentBackground),
                new Dictionary<string, SkiaGraphInput> { ["color"] = new(input.Surface, GraphInputSource.TargetColor) });
            using var srgb = SKColorSpace.CreateSrgb(); var output = request.ResolveTarget();
            using var surface = SKSurface.Create(new SKImageInfo(output.PixelWidth, output.PixelHeight, SKColorType.Bgra8888, SKAlphaType.Premul, srgb));
            surface.Canvas.ClipRect(new(0, 0, output.PixelWidth, output.PixelHeight)); surface.Canvas.Clear(SKColors.Transparent);
            using var opacity = new SKPaint { Color = SKColors.White.WithAlpha(parts[0].OpacityByte) };
            surface.Canvas.SaveLayer(opacity);
            foreach (var part in parts)
                if (part == selected[^1]) surface.Canvas.DrawImage(result.Output.Image, 0, 0);
                else if (!selected.Contains(part)) surface.Canvas.DrawImage(part.Surface.Image, 0, 0);
            surface.Canvas.Restore(); using var image = surface.Snapshot(); return Pixels(image);
        }
        finally { foreach (var part in parts) part.Dispose(); }
    }
}
