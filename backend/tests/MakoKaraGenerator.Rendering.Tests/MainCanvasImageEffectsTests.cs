using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class MainCanvasImageEffectsTests : MainCanvasImageEffectsTestBase
{

    [Theory]
    [InlineData(false, false, 640, 360)] [InlineData(true, false, 640, 360)]
    [InlineData(false, true, 320, 180)] [InlineData(true, true, 480, 180)]
    public void 主Render自动最高层重组保留真实注音描边阴影并只应用一次共同透明度(bool ruby, bool decorations, int width, int height)
    {
        var request = Request(Snapshot(), width: width, height: height); var recipe = new SceneCaptureRecipe(ruby, decorations, decorations, false, SceneCaptureRegion.FillAndStroke);
        using var graph = Tint("first", "half4(c.b,c.r,c.g,c.a)");
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), graph, recipe, Bounds)]);
        using var budget = new ImageSurfaceBudgetSession(); using var renderer = new SkiaRenderPipeline(null, null, budget, resources);
        var actualRequest = Bindings(request, Bind("effect", Line(request)));
        using var actual = renderer.Render(actualRequest);
        Close(ExpectedParts(request, recipe, graph), actual.Pixels.ToArray());
        Assert.Empty(actual.ImageEffectDiagnostics); Assert.Equal(0, budget.Usage.ActiveSurfaces); Assert.Equal(0, budget.Usage.EstimatedBytes);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(.5)]
    [InlineData(1)]
    public void 同实例重复图逐级混合并在零权重时保留上游(double weight)
    {
        var request = Request(Snapshot());
        var first = Bind("same", Line(request));
        var second = first with { Binding = first.Binding with { Stage = 1, Weight = weight } };
        using var graph = Tint("first");
        using var reference = Tint("expected", $"half4(c.rgb*{(.5 - .25 * weight).ToString(System.Globalization.CultureInfo.InvariantCulture)},c.a)");
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), graph, Whole, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);
        using var actual = renderer.Render(Bindings(request, first, second));
        Close(ExpectedParts(request, Whole, reference), actual.Pixels.ToArray());
        if (weight == 0)
        {
            using var omitted = renderer.Render(Bindings(request, first));
            Assert.Equal(omitted.Pixels.ToArray(), actual.Pixels.ToArray());
        }
        Assert.Throws<PreparedFrameException>(() => Bindings(request, first, first));
    }

    [Fact]
    public void 两个整行图读取前图真实彩色结果并拒绝部分融合范围()
    {
        var request = Request(Snapshot()); var target = Line(request);
        using var first = Tint("first"); using var last = Tint("last"); using var quarter = Tint("quarter", "half4(c.rgb*.25,c.a)");
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), first, Whole, Bounds), new(Catalog.GetGraph("last"), last, Whole, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);
        using var actual = renderer.Render(Bindings(request, Bind("first", target), Bind("last", target, "last")));
        Close(ExpectedParts(request, Whole, quarter), actual.Pixels.ToArray());
        using var partialResources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), first, Whole, Bounds), new(Catalog.GetGraph("last"), last, Fill, Bounds)]);
        using var partial = new SkiaRenderPipeline(null, null, null, partialResources);
        var error = Assert.Throws<EffectFailureException>(() => partial.Render(Bindings(request, Bind("first", target), Bind("last", target, "last"))));
        Assert.Equal("ImageEffectPartialFusion", error.Code); Assert.Equal(new Fx.EffectInstanceId("last"), error.InstanceId); Assert.Equal("artifact-last", error.ArtifactHash);
        Assert.Contains("调整效果顺序或捕获范围", error.InnerException!.Message);
    }

    [Fact]
    public void 不相交部件配方独立生效不同配方可完整包含前图融合()
    {
        var request = Request(Snapshot()); var target = Line(request);
        using var first = Tint("first"); using var last = Tint("last", "half4(c.b,c.r,c.g,c.a)");
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), first, Fill, Bounds), new(Catalog.GetGraph("last"), last, Whole, Bounds)]);
        using var budget = new ImageSurfaceBudgetSession(); using var renderer = new SkiaRenderPipeline(null, null, budget, resources);
        using var actual = renderer.Render(Bindings(request, Bind("first", target), Bind("last", target, "last")));
        Assert.Contains(actual.Pixels.ToArray(), value => value != 0); Assert.Equal(0, budget.Usage.ActiveSurfaces);
    }

    [Fact]
    public void 元素效果真实排除原字形注音且后续整行读取元素结果()
    {
        var request = Request(Snapshot(false, true)); var line = Line(request);
        var token = new Fx.ImageEffectTarget.Token(request.PreparedFrame!.FinalGeometry.Single(item => item.WithRuby.TokenId.Value == "token").WithRuby);
        using var first = Tint("first"); using var last = Tint("last");
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), first, Whole, Bounds), new(Catalog.GetGraph("last"), last, Whole, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);
        var actualRequest = Bindings(request, Bind("token-effect", token), Bind("line-effect", line, "last"));
        using var actual = renderer.Render(actualRequest);
        // 独立样式 writer 给该元素降一半亮度，再由单个整行图降一半：应和子图→父图一致。
        var source = request.PreparedFrame!;
        var baseline = StaticStyleProjection.SourceStyles(request.Project)[token.Target.TokenId];
        static double HalfLight(byte value) => SkiaTestReadback.Encode(SkiaTestReadback.Decode(value / 255d) * .5);
        Fx.MaterialValue Color(RgbaColor c) => Fx.MaterialValue.Solid(new(HalfLight(c.Red), HalfLight(c.Green), HalfLight(c.Blue), c.Alpha / 255d));
        var styled = new PreparedRenderFrame(request.Project, request.TimeUs, source.OutputMode, source.Target, source.Scene, [],
            [new(token.Target, TestStyle.Update(Color(baseline.UnsungColor), Color(baseline.SungColor)))]);
        using var expected = renderer.Render(request with { PreparedFrame = styled.WithImageEffects([Bind("only-line", line, "last")]) });
        Close(expected.Pixels.ToArray(), actual.Pixels.ToArray(), 3);
    }

    [Fact]
    public void 元素和整行发生部分融合时按后续真实实例拒绝()
    {
        var request = Request(Snapshot(false, true)); var token = new Fx.ImageEffectTarget.Token(request.PreparedFrame!.FinalGeometry[0].WithRuby);
        using var first = Tint("first"); using var last = Tint("last");
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), first, Whole, Bounds), new(Catalog.GetGraph("last"), last, Fill, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);
        var error = Assert.Throws<EffectFailureException>(() => renderer.Render(Bindings(request, Bind("token", token), Bind("line", Line(request), "last"))));
        Assert.Equal("ImageEffectPartialFusion", error.Code); Assert.Equal(new Fx.EffectInstanceId("line"), error.InstanceId);
    }

    [Theory]
    [InlineData(false)] [InlineData(true)]
    public void 无目标输入图按用户规则替换全部部件且真实下层不含自身(bool transparent)
    {
        var request = Request(Snapshot(), transparent); var line = Line(request);
        var graph = new ImageGraphDefinition("below", ImageGraphDefinition.CurrentVersion,
            [new("below", GraphInputSource.BackdropBelow, ShaderSurfaceKind.Color, true, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas)], [], [],
            GraphReference.Input("below"), GraphCoordinateSpace.Canvas, 0, GraphAnchorMode.ColorOnly, GraphCompositeMode.SourceOver);
        using var compiled = CompiledImageGraph.Compile(ImageGraphCompiler.Compile(graph, [], []));
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), compiled, Whole, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);
        using var actual = renderer.Render(Bindings(request, Bind("below", line)));
        for (int i = 0; i < actual.Pixels.Length; i += 4)
        {
            Assert.Equal(transparent ? 0 : 255, actual.Pixels[i + 3]);
            if (!transparent) { Assert.Equal(60, actual.Pixels[i]); Assert.Equal(40, actual.Pixels[i + 1]); Assert.Equal(25, actual.Pixels[i + 2]); }
        }
    }

    [Theory]
    [InlineData("budget")] [InlineData("missing")] [InlineData("disposed")]
    public void 资源和预算错误附加真实实例失败后回收所有表面(string kind)
    {
        var request = Request(Snapshot()); var binding = Bind("bad", Line(request));
        using var graph = Tint("first"); using var resources = new SceneImageEffectResources(kind == "missing" ? [] : [new(Catalog.GetGraph("first"), graph, Whole, Bounds)]);
        if (kind == "disposed") resources.Dispose();
        using var budget = new ImageSurfaceBudgetSession(kind == "budget" ? new() { MaximumSurfaces = 2 } : null);
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources);
        var error = Assert.Throws<EffectFailureException>(() => renderer.Render(Bindings(request, binding)));
        Assert.Equal(binding.InstanceId, error.InstanceId); Assert.Equal(binding.ArtifactHash, error.ArtifactHash);
        if (kind == "budget") Assert.Equal("ImageSurfaceBudgetExceeded", error.Code);
        if (kind == "missing") Assert.Equal("ImageEffectResourceUnavailable", error.Code);
        Assert.Equal(0, budget.Usage.ActiveSurfaces); Assert.Equal(0, budget.Usage.EstimatedBytes);
    }

    [Fact]
    public void 取消与无图路径保持原入口不消费固定资源()
    {
        var request = Request(Snapshot()); using var graph = Tint("first"); using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), graph, Whole, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources); using var original = new SkiaRenderPipeline();
        using var expected = original.Render(request); using var actual = renderer.Render(request);
        Assert.Equal(expected.Pixels.ToArray(), actual.Pixels.ToArray());
        using var cancel = new CancellationTokenSource(); cancel.Cancel();
        Assert.Throws<OperationCanceledException>(() => renderer.Render(Bindings(request, Bind("cancel", Line(request))) with { CancellationToken = cancel.Token }));
    }

    [Fact]
    public void 正式组调度消费显式空配方而单绑定入口继续独立拒绝()
    {
        var request = Request(Snapshot());
        string root = request.Project.LyricPresentation.FindProgram("primary")!.RootContainerId;
        using var graph = Tint("first");
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), graph, Whole, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);

        // The full main-canvas scheduler now owns group composition. The
        // single-binding ExecuteSceneImageEffect API below stays explicitly gated.
        // Whole has no descendant groups, so this real root receives empty source
        // selection: consume with Info and keep its descendants unchanged.
        using var expected = renderer.Render(request);
        using var actual = renderer.Render(Bindings(request,
            Bind("group", new Fx.ImageEffectTarget.Group(new(new(root))))));
        Close(expected.PixelMemory.ToArray(), actual.PixelMemory.ToArray(), 3);
        var diagnostic = Assert.Single(actual.SceneDiagnostics.Where(item => item.Diagnostic.Code == "GroupImageEffectNoSelectedChildren"));
        Assert.Equal(new Fx.EffectInstanceId("group"), diagnostic.InstanceId);
        Assert.Equal(Fx.DiagnosticSeverity.Info, diagnostic.Diagnostic.Severity);
    }

    [Fact]
    public void R3Core单绑定执行入口复用组图明确拒绝()
    {
        var request = Request(Snapshot());
        string root = request.Project.LyricPresentation.FindProgram("primary")!.RootContainerId;
        var binding = Bind("group-direct", new Fx.ImageEffectTarget.Group(new(new(root))));
        using var graph = Tint("first");
        using var renderer = new SkiaRenderPipeline();
        var error = Assert.Throws<EffectFailureException>(() => renderer.ExecuteSceneImageEffect(
            Bindings(request, binding), binding, Program("first", graph), new Dictionary<string, SkiaGraphInput>(), null));

        Assert.Equal("GroupImageEffectUnsupported", error.Code);
        Assert.Equal("ExecuteImageGraph", error.Stage);
        Assert.Equal(binding.InstanceId, error.InstanceId);
    }

    [Fact]
    public void 透明旁路不形成融合限制并返回真实诊断()
    {
        var request = Request(Snapshot());
        var definition = new ImageGraphDefinition("background", ImageGraphDefinition.CurrentVersion,
            [new("media", GraphInputSource.BackgroundMedia, ShaderSurfaceKind.Color, true, GraphBackgroundRequirement.Media, GraphCoordinateSpace.Canvas),
                new("color", GraphInputSource.TargetColor, ShaderSurfaceKind.Color, true, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas)], [], [],
            GraphReference.Input("media"), GraphCoordinateSpace.Canvas, 0, GraphAnchorMode.ColorOnly, GraphCompositeMode.SourceOver, bypassInput: GraphReference.Input("color"));
        using var first = CompiledImageGraph.Compile(ImageGraphCompiler.Compile(definition, [], [])); using var last = Tint("last");
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), first, Whole, Bounds), new(Catalog.GetGraph("last"), last, Fill, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);
        using var actual = renderer.Render(Bindings(request, Bind("bypass", Line(request)), Bind("tint", Line(request), "last")));
        Close(ExpectedParts(request, Fill, last), actual.Pixels.ToArray());
        var diagnostic = Assert.Single(actual.ImageEffectDiagnostics);
        Assert.Equal(new Fx.EffectInstanceId("bypass"), diagnostic.InstanceId); Assert.Equal(Catalog.GetGraph("first"), diagnostic.Graph);
        Assert.Equal("media", diagnostic.InputId); Assert.Equal("TransparentBackgroundDependency", diagnostic.Code);
        var cached = new CachedRenderPipeline(renderer);
        var fixedRequest = Bindings(request, Bind("bypass", Line(request)), Bind("tint", Line(request), "last"));
        using var fresh = cached.Render(fixedRequest); using var hit = cached.Render(fixedRequest);
        Assert.Equal(actual.ImageEffectDiagnostics.ToArray(), fresh.ImageEffectDiagnostics.ToArray()); Assert.Equal(fresh.ImageEffectDiagnostics.ToArray(), hit.ImageEffectDiagnostics.ToArray());
        Assert.Equal(fresh.Pixels.ToArray(), hit.Pixels.ToArray());
    }

    [Fact]
    public void 前奏单元图保留同行其他单元歌词与注音()
    {
        var request = Request(ProjectSnapshot.FromProject(LeadInFixture.Create(true, true)), time: 9_000_000);
        var mark = request.PreparedFrame!.FinalGeometry.First().WithRuby;
        using var first = Tint("first");
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), first, Fill, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources); using var original = new SkiaRenderPipeline();
        using var actual = renderer.Render(Bindings(request, Bind("mark", new Fx.ImageEffectTarget.Token(mark))));
        using var expected = original.Render(request);
        Assert.False(expected.Pixels.SequenceEqual(actual.Pixels));
        var source = request.PreparedFrame;
        var hidden = new PreparedRenderFrame(request.Project, request.TimeUs, source.OutputMode, source.Target, source.Scene, [],
            [new(mark, new(opacityFactor: 0))]);
        using var below = original.Render(request with { PreparedFrame = hidden });
        var captureTarget = new SceneCaptureTarget.Token(mark);
        using var stroke = original.CaptureSceneColorPart(request, captureTarget, SceneColorPart.BaseStroke, Bounds, first.Plan.Budget);
        using var shadow = original.CaptureSceneColorPart(request, captureTarget, SceneColorPart.BaseShadow, Bounds, first.Plan.Budget);
        using var fill = original.CaptureSceneColorPart(request, captureTarget, SceneColorPart.BaseFill, Bounds, first.Plan.Budget);
        using var result = first.Execute(new(request.TimeUs, 640, 360, Bounds, 1, 1, Fx.ParameterValues.Empty, true),
            new Dictionary<string, SkiaGraphInput> { ["color"] = new(fill.Surface, GraphInputSource.TargetColor) });
        using var srgb = SKColorSpace.CreateSrgb(); var info = new SKImageInfo(640, 360, SKColorType.Bgra8888, SKAlphaType.Premul, srgb);
        using var background = new SKBitmap(info); System.Runtime.InteropServices.Marshal.Copy(below.Pixels.ToArray(), 0, background.GetPixels(), below.Pixels.Length);
        using var surface = SKSurface.Create(SkiaColorSpaces.LinearColor(info.Width, info.Height));
        surface.Canvas.ClipRect(new(0, 0, 640, 360)); surface.Canvas.Clear(SKColors.Transparent); surface.Canvas.DrawBitmap(background, 0, 0);
        using var opacity = new SKPaint { Color = SKColors.White.WithAlpha(fill.OpacityByte) }; surface.Canvas.SaveLinearLayer(opacity);
        surface.Canvas.DrawImage(stroke.Surface.Image, 0, 0); surface.Canvas.DrawImage(shadow.Surface.Image, 0, 0); surface.Canvas.DrawImage(result.Output.Image, 0, 0);
        surface.Canvas.Restore(); using var image = surface.Snapshot();
        Close(Pixels(image), actual.Pixels.ToArray());
    }

    [Fact]
    public void 固定资源遗漏后一个图时归属后一个实例()
    {
        var request = Request(Snapshot()); using var first = Tint("first");
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), first, Whole, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);
        var last = Bind("missing-last", Line(request), "last");
        var error = Assert.Throws<EffectFailureException>(() => renderer.Render(Bindings(request, Bind("first", Line(request)), last)));
        Assert.Equal("ImageEffectResourceUnavailable", error.Code); Assert.Equal(last.InstanceId, error.InstanceId);
    }

    [Fact]
    public void 同实例自身后置粒子下层捕获在异处采样明确排除()
    {
        var request = OwnedRequest(); var binding = Bind("same", Line(request));
        var prepared = request.PreparedFrame!.WithVisualOutput([new(binding.InstanceId, new("dots"), Fx.OverlayLayer.BehindText,
            [new(new(20, 20), 5, new(1, 0, 0, 1))])], []);
        var spot = OwnedLineSpot(request); using var graph = OwnedProbe("below", spot);
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), graph, Whole, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);
        using var actual = renderer.Render(request with { PreparedFrame = prepared.WithImageEffects([binding]) });
        OwnedStripeNear(actual, spot, 0, 0, 0, 0);
        Assert.True(OwnedPixel(actual, 20, 20)[2] > 240);
        Assert.Empty(actual.ImageEffectDiagnostics);
    }

    [Fact]
    public void 真实下层保留已合成歌词及前一标记并排除当前标记()
    {
        var request = Request(ProjectSnapshot.FromProject(LeadInFixture.Create(true, true)), transparent: false, time: 15_000_000);
        var source = request.PreparedFrame!; var second = source.FinalLineGeometry.Single(l => l.Target.LineId.Value == "second").Target;
        var definition = new ImageGraphDefinition("below", ImageGraphDefinition.CurrentVersion,
            [new("below", GraphInputSource.BackdropBelow, ShaderSurfaceKind.Color, true, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas)], [], [],
            GraphReference.Input("below"), GraphCoordinateSpace.Canvas, 0, GraphAnchorMode.ColorOnly, GraphCompositeMode.SourceOver);
        using var graph = CompiledImageGraph.Compile(ImageGraphCompiler.Compile(definition, [], []));
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), graph, Whole, Bounds)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources); using var original = new SkiaRenderPipeline();
        using var actual = renderer.Render(Bindings(request, Bind("below", new Fx.ImageEffectTarget.Line(second))));
        var hidden = new PreparedRenderFrame(request.Project, request.TimeUs, source.OutputMode, source.Target, source.Scene, [],
            [.. source.FinalGeometry.Where(t => t.WithRuby.BindingId == second.BindingId).Select(t => new Fx.TokenFamilyStyle(t.WithRuby, new(opacityFactor: 0)))]);
        using var expected = original.Render(request with { PreparedFrame = hidden });
        Close(expected.Pixels.ToArray(), actual.Pixels.ToArray());
    }
}
