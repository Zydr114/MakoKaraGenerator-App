using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class MainCanvasImageEffectsSurfaceReleaseTests : MainCanvasImageEffectsTestBase
{
    private static CompiledImageGraph FullCanvasTransformGraph(string id, string expression = "half4(c.rgb*.9,c.a)",
        GraphCompositeMode composite = GraphCompositeMode.SourceOver, bool requireMedia = false)
    {
        var shader = new ShaderProgramDefinition(id + ".sksl",
            "uniform shader color; half4 main(float2 p) { half4 c=color.eval(p); return " + expression + "; }",
            ShaderProgramDefinition.RasterProfile, [], [new("color", ShaderSurfaceKind.Color)]);
        List<GraphInputDefinition> inputs =
        [
            new("color", GraphInputSource.TargetColor, ShaderSurfaceKind.Color, true, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas),
        ];
        if (requireMedia)
            inputs.Add(new("media", GraphInputSource.BackgroundMedia, ShaderSurfaceKind.Color, true, GraphBackgroundRequirement.Media, GraphCoordinateSpace.Canvas));
        if (composite == GraphCompositeMode.ReplaceCoveredBackdrop)
            inputs.Add(new("mask", GraphInputSource.GlyphCoverage, ShaderSurfaceKind.Coverage, true, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas));
        var nodeBounds = new GraphNodeBounds(new GraphExpansion.Literal(0), 0, 16, GraphEdgeMode.Transparent);
        List<ImageGraphNode> nodes =
        [
            new ImageGraphNode.RuntimeShader("shade", id, ShaderSurfaceKind.Color, [], [new("color", GraphReference.Input("color"))], nodeBounds),
            new ImageGraphNode.Transform("fit", GraphReference.Node("shade"), SceneMatrix.Identity, Bounds, nodeBounds),
        ];
        if (requireMedia)
            nodes.Add(new ImageGraphNode.Blend("mix", GraphReference.Node("fit"), GraphReference.Input("media"), GraphBlendMode.SourceOver, nodeBounds));
        var output = GraphReference.Node(requireMedia ? "mix" : "fit");
        var definition = new ImageGraphDefinition(id, ImageGraphDefinition.CurrentVersion, inputs, [], nodes, output,
            GraphCoordinateSpace.Canvas, 0, GraphAnchorMode.ColorOnly, composite,
            compositeCoverage: composite == GraphCompositeMode.ReplaceCoveredBackdrop ? GraphReference.Input("mask") : null,
            bypassInput: requireMedia ? GraphReference.Input("color") : null);
        return CompiledImageGraph.Compile(ImageGraphCompiler.Compile(definition, [], [new(id, shader)]));
    }

    [Fact]
    public void 连续SourceOver图立即释放临时输入与过期历史使峰值与链长无关()
    {
        var request = Request(WithoutRuby(Snapshot(decorated: true)));
        var target = Line(request);
        using var graph = FullCanvasTransformGraph("chain");
        using var resources = new SceneImageEffectResources([Program("first", graph)]);

        using var shortBudget = new ImageSurfaceBudgetSession();
        using var shortRenderer = new SkiaRenderPipeline(null, null, shortBudget, resources);
        using var shortRender = shortRenderer.Render(Bindings(request, Bind("g0", target), Bind("g1", target)));

        var tenBindings = Enumerable.Range(0, 10).Select(i => Bind("g" + i, target)).ToArray();
        using var longBudget = new ImageSurfaceBudgetSession(new() { MaximumSurfaces = shortBudget.Usage.PeakSurfaces });
        using var longRenderer = new SkiaRenderPipeline(null, null, longBudget, resources);
        using var longRender = longRenderer.Render(Bindings(request, tenBindings));

        Assert.Equal(shortBudget.Usage.PeakSurfaces, longBudget.Usage.PeakSurfaces);
        Assert.Equal(shortBudget.Usage.PeakBytes, longBudget.Usage.PeakBytes);
        Assert.Equal(0, longBudget.Usage.ActiveSurfaces);
        Assert.Equal(0, longBudget.Usage.EstimatedBytes);
        Assert.Contains(longRender.Pixels.ToArray(), value => value != 0);
    }

    [Fact]
    public void 旁路图立即释放临时输入与旁路结果不累积表面峰值()
    {
        var request = Request(WithoutRuby(Snapshot(decorated: false)), transparent: true);
        var target = Line(request);
        using var bypassGraph = FullCanvasTransformGraph("bypass", requireMedia: true);
        using var tintGraph = FullCanvasTransformGraph("tint");
        using var resources = new SceneImageEffectResources([Program("first", bypassGraph), Program("last", tintGraph)]);

        var bindings = Enumerable.Range(0, 8).Select(i => Bind("bypass-" + i, target, "first"))
            .Append(Bind("final", target, "last")).ToArray();
        using var budget = new ImageSurfaceBudgetSession(new() { MaximumSurfaces = 7 });
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources);
        using var rendered = renderer.Render(Bindings(request, bindings));

        Assert.Equal(8, rendered.ImageEffectDiagnostics.Length);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
        Assert.Equal(0, budget.Usage.EstimatedBytes);
        Assert.Contains(rendered.Pixels.ToArray(), value => value != 0);
    }

    [Fact]
    public void 替换合成后接多段SourceOver保留替换覆盖同时释放多余历史()
    {
        var request = Request(WithoutRuby(Snapshot(decorated: false)), transparent: false);
        var target = Line(request);
        using var replace = FullCanvasTransformGraph("replace", "half4(0,0,0,0)", GraphCompositeMode.ReplaceCoveredBackdrop);
        using var pass = FullCanvasTransformGraph("pass", "c");
        using var resources = new SceneImageEffectResources([Program("first", replace), Program("last", pass)]);

        using var twoStepBudget = new ImageSurfaceBudgetSession();
        using var twoStepRenderer = new SkiaRenderPipeline(null, null, twoStepBudget, resources);
        using var twoStep = twoStepRenderer.Render(Bindings(request, Bind("r0", target, "first"), Bind("p0", target, "last"), Bind("p1", target, "last")));

        var many = new[] { Bind("r0", target, "first") }
            .Concat(Enumerable.Range(0, 8).Select(i => Bind("p" + i, target, "last"))).ToArray();
        using var manyBudget = new ImageSurfaceBudgetSession(new() { MaximumSurfaces = twoStepBudget.Usage.PeakSurfaces });
        using var manyRenderer = new SkiaRenderPipeline(null, null, manyBudget, resources);
        using var chained = manyRenderer.Render(Bindings(request, many));

        Assert.Equal(twoStep.Pixels.ToArray(), chained.Pixels.ToArray());
        Assert.Equal(twoStepBudget.Usage.PeakSurfaces, manyBudget.Usage.PeakSurfaces);
        Assert.Equal(0, manyBudget.Usage.ActiveSurfaces);
        Assert.Equal(0, manyBudget.Usage.EstimatedBytes);
    }

    [Fact]
    public void 十四词元全画布Transform图按成员流式执行不撞爆64张全屏预算()
    {
        // 复现 14 词元全装饰（辉光／阴影／描边／填充）行，全部词元绑定全画布 Transform 图（等效 1080p 下 512 MiB ≈ 64 张全屏表面）。
        const int tokenCount = 14;
        string text = "どうして君は泣いているの歌う";
        var tokens = Enumerable.Range(0, tokenCount)
            .Select(i => MakoKaraGenerator.Core.Lyrics.LyricToken.Create($"t-{i:00}", text[i].ToString(),
                new(i * 200_000L, (i + 1) * 200_000L), MakoKaraGenerator.Core.Lyrics.TimingStatus.Edited))
            .ToArray();
        var line = MakoKaraGenerator.Core.Lyrics.LyricLine.Create("line-0021", text, new(0, 5_000_000),
            MakoKaraGenerator.Core.Lyrics.TimingStatus.Edited, tokens);
        var style = LyricStyle.Default with
        {
            FontFamilyName = "Noto Sans CJK SC", FontSizePx = 36, Opacity = 1f,
            UnsungColor = new(220, 230, 255, 255), SungColor = new(255, 200, 120, 255),
            Stroke = StrokeSpec.Create(new(20, 40, 120, 255), 3),
            Shadow = ShadowSpec.Create(new(0, 0, 0, 180), angleDegrees: 45, distancePx: 6, blurRadiusPx: 2),
            Glow = new GlowSpec { SpreadPx = 2, BlurRadiusPx = 4, Color = new(120, 200, 255, 180) },
        };
        var snapshot = ProjectSnapshot.FromProject(Project.Create("14-token-transform",
            Composition.Create(640, 360, MakoKaraGenerator.Core.Time.FrameRate.Fps30, new(10, 14, 24), 5_000_000),
            MakoKaraGenerator.Core.Lyrics.LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(style)));
        var request = Request(snapshot, transparent: false, width: 640, height: 360, time: 1_500_000);
        var tokenGeometries = request.PreparedFrame!.FinalGeometry.ToArray();
        Assert.Equal(tokenCount, tokenGeometries.Length);

        using var wind = FullCanvasTransformGraph("wind-token", "half4(c.rgb*.85,c.a)");
        using var resources = new SceneImageEffectResources([new(Catalog.GetGraph("first"), wind,
            new SceneCaptureRecipe(true, true, true, false, SceneCaptureRegion.FillAndStroke, IncludeGlow: true), Bounds)]);
        var bindingValue = new Fx.GraphBindingValue(Catalog.GetGraph("first"), Fx.ParameterValues.Empty, Fx.GraphUniformValues.Empty,
            new([new("fit", new(Fx.Affine2.Translation(2, -1), new(0, 0, 640, 360)))]));
        var bindings = tokenGeometries.Select((geometry, index) =>
            new PreparedImageEffectBinding(new($"wind-{index}"), "artifact-wind",
                new Fx.ImageEffectBinding(new Fx.ImageEffectTarget.Token(geometry.WithRuby), bindingValue)))
            .ToArray();

        long fullSurfaceBytes = 640L * 360 * 8;
        // 严格卡在 24 张表面、20 张全屏字节预算内（原实现需 ~88 张，远超 64 张上限）。
        using var tightBudget = new ImageSurfaceBudgetSession(new() { MaximumSurfaces = 24, MaximumBytes = fullSurfaceBytes * 20 });
        using var tightRenderer = new SkiaRenderPipeline(null, null, tightBudget, resources, false, null, true, graphPixelChecks: false);
        using var tightRendered = tightRenderer.Render(Bindings(request, bindings));

        using var fullBudget = new ImageSurfaceBudgetSession(new() { MaximumSurfaces = 28, MaximumBytes = fullSurfaceBytes * 28 });
        using var fullRenderer = new SkiaRenderPipeline(null, null, fullBudget, resources, false, null, true, graphPixelChecks: false) { TightObjectRegions = false };
        using var fullRendered = fullRenderer.Render(Bindings(request, bindings));

        Assert.Empty(tightRendered.ImageEffectDiagnostics);
        SkiaTestReadback.AssertRasterDifference(fullRendered.Pixels.ToArray(), tightRendered.Pixels.ToArray(),
            maxChannelDelta: 8, maxChangedPixels: 64);
        Assert.True(tightBudget.Usage.PeakSurfaces <= 24, $"预期流式执行峰值表面 <= 24，实际 {tightBudget.Usage.PeakSurfaces}");
        // 单字原样部件紧致捕获＋空表面最小化后，峰值字节比整屏原样捕获显著更低（节省 4 张原样部件＋1 张空表面 ≈ 5 屏）。
        Assert.True(fullBudget.Usage.PeakBytes - tightBudget.Usage.PeakBytes >= fullSurfaceBytes * 4,
            $"预期单字紧致捕获显著降低峰值字节：{fullBudget.Usage.PeakBytes} → {tightBudget.Usage.PeakBytes}");
        Assert.Equal(0, tightBudget.Usage.ActiveSurfaces);
        Assert.Equal(0, tightBudget.Usage.EstimatedBytes);
        Assert.Contains(tightRendered.Pixels.ToArray(), value => value != 0);
    }

    [Fact]
    public void 部分词元流式执行后再交由整行图结果与像素完整且不泄漏表面()
    {
        var request = Request(WithoutRuby(Snapshot(decorated: true, secondToken: true)), transparent: false);
        var token0 = new Fx.ImageEffectTarget.Token(request.PreparedFrame!.FinalGeometry[0].WithRuby);
        var lineTarget = Line(request);
        using var tokenGraph = FullCanvasTransformGraph("token-pass", "half4(c.r*.5,c.g,c.b,c.a)");
        using var lineGraph = FullCanvasTransformGraph("line-pass", "half4(c.r,c.g*.5,c.b,c.a)");
        using var resources = new SceneImageEffectResources([Program("first", tokenGraph), Program("last", lineGraph)]);

        using var budget = new ImageSurfaceBudgetSession(new() { MaximumSurfaces = 16 });
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources, false, null, true, graphPixelChecks: false);
        using var rendered = renderer.Render(Bindings(request, Bind("t0", token0, "first"), Bind("line", lineTarget, "last")));

        Assert.Empty(rendered.ImageEffectDiagnostics);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
        Assert.Equal(0, budget.Usage.EstimatedBytes);
        Assert.Contains(rendered.Pixels.ToArray(), value => value != 0);
    }

    [Fact]
    public void 多词元双态材质配全画布Transform图按成员几何收紧材质产物且逐像素等价()
    {
        // 复现 PR #54 (RGBA16F) 下的表面预算回归：12 个词元各自绑定未唱＋已唱材质（共 24 个常驻材质层），
        // 且末词元带全画布 Transform 图使对象 WorkBounds 退回全画布。
        const int tokenCount = 12;
        string text = "滲色血界月狂ノ獄歌う夜空";
        var tokens = Enumerable.Range(0, tokenCount)
            .Select(i => MakoKaraGenerator.Core.Lyrics.LyricToken.Create($"t-{i:00}", text[i].ToString(),
                new(i * 200_000L, (i + 1) * 200_000L), MakoKaraGenerator.Core.Lyrics.TimingStatus.Edited))
            .ToArray();
        var line = MakoKaraGenerator.Core.Lyrics.LyricLine.Create("line-mat", text, new(0, 5_000_000),
            MakoKaraGenerator.Core.Lyrics.TimingStatus.Edited, tokens);
        var style = LyricStyle.Default with
        {
            FontFamilyName = "Noto Sans CJK SC", FontSizePx = 36, Opacity = 1f,
            UnsungColor = new(220, 230, 255, 255), SungColor = new(255, 200, 120, 255),
            Stroke = null, Shadow = null, Glow = null,
        };
        var materialPkg = MixedEffectPackageFixture.MaterialContents();
        var definition = EffectPackageDefinition.Read(materialPkg);
        using var native = CompiledPackageGraphExports.Compile(definition);
        var matHandle = native.Resources.GetMaterial("ink");
        var unsungMat = (Fx.MaterialValue.PackageMaterial)Fx.MaterialValue.PackageExport(matHandle,
            new Fx.ParameterValues([new("amount", new Fx.ParameterValue.Number(0.25))]));
        var sungMat = (Fx.MaterialValue.PackageMaterial)Fx.MaterialValue.PackageExport(matHandle,
            new Fx.ParameterValues([new("amount", new Fx.ParameterValue.Number(0.9))]));

        var snapshot = ProjectSnapshot.FromProject(Project.Create("12-token-material-transform",
            Composition.Create(640, 360, MakoKaraGenerator.Core.Time.FrameRate.Fps30, new(10, 14, 24), 5_000_000),
            MakoKaraGenerator.Core.Lyrics.LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(style))
            with { Effects = new([materialPkg], []) });
        var request = Request(snapshot, transparent: false, width: 640, height: 360, time: 1_100_000);
        var tokenGeometries = request.PreparedFrame!.FinalGeometry.ToArray();
        Assert.Equal(tokenCount, tokenGeometries.Length);

        var writer = new PreparedMaterialOwner.Script(new("mat-writer"), "artifact-mat");
        var matBindings = new List<PreparedMaterialBinding>();
        var tokenStyles = new List<Fx.TokenFamilyStyle>();
        foreach (var geometry in tokenGeometries)
        {
            var target = new Fx.ImageEffectTarget.Token(geometry.WithRuby);
            matBindings.Add(new(writer, target, PreparedMaterialSlot.UnsungFill, unsungMat));
            matBindings.Add(new(writer, target, PreparedMaterialSlot.SungFill, sungMat));
            tokenStyles.Add(new(geometry.WithRuby, TestStyle.Update(unsungMat, sungMat)));
        }

        using var transformGraph = FullCanvasTransformGraph("token-fit", "half4(c.rgb*.9,c.a)");
        using var resources = new SceneImageEffectResources(
            [new(Catalog.GetGraph("first"), transformGraph,
                new SceneCaptureRecipe(true, true, true, false, SceneCaptureRegion.FillAndStroke, IncludeGlow: false), Bounds)],
            images: null,
            materials: [native.CreateMaterialProgram(matHandle, Bounds)]);
        var graphBindingValue = new Fx.GraphBindingValue(Catalog.GetGraph("first"), Fx.ParameterValues.Empty, Fx.GraphUniformValues.Empty,
            new([new("fit", new(Fx.Affine2.Identity, new(0, 0, 640, 360)))]));
        var lastToken = new Fx.ImageEffectTarget.Token(tokenGeometries[^1].WithRuby);
        var baseFrame = request.PreparedFrame;
        var prepared = new PreparedRenderFrame(baseFrame.Snapshot, baseFrame.TimeUs, baseFrame.OutputMode, baseFrame.Target,
            baseFrame.Scene, baseFrame.TokenTransforms, [.. tokenStyles], baseFrame.Diagnostics, baseFrame.MarkTransforms, baseFrame.MarkStyles,
            baseFrame.LineTransforms, baseFrame.GroupTransforms, [.. matBindings], baseFrame.SourceMaterials)
            .WithImageEffects([new PreparedImageEffectBinding(new("fit-last"), "artifact-fit",
                new Fx.ImageEffectBinding(lastToken, graphBindingValue))]);
        var fullRequest = request with { PreparedFrame = prepared };

        long fullSurfaceBytes = 640L * 360 * 8;
        // 收紧前 24 个全画布材质产物至少占 24 张全屏 RGBA16F（外加捕获与 Transform 节点需 > 28 张）；
        // 严格限制在 12 张全屏字节预算内：未收紧必抛 ImageSurfaceBudgetExceeded，收紧后顺利通过。
        long strictBytes = fullSurfaceBytes * 12;
        using (var failBudget = new ImageSurfaceBudgetSession(new() { MaximumBytes = strictBytes }))
        using (var failRenderer = new SkiaRenderPipeline(null, null, failBudget, resources, false, null, true, graphPixelChecks: false)
        { TightObjectRegions = false, SkipKnownEmptyParts = false })
        {
            var ex = Assert.Throws<EffectFailureException>(() => failRenderer.Render(fullRequest));
            Assert.Equal("ImageSurfaceBudgetExceeded", ex.Code);
        }

        using var relaxedBudget = new ImageSurfaceBudgetSession(new() { MaximumBytes = fullSurfaceBytes * 64 });
        using var fullRenderer = new SkiaRenderPipeline(null, null, relaxedBudget, resources, false, null, true, graphPixelChecks: false)
        { TightObjectRegions = false, SkipKnownEmptyParts = false };
        using var fullRendered = fullRenderer.Render(fullRequest);

        using var tightBudget = new ImageSurfaceBudgetSession(new() { MaximumBytes = strictBytes });
        using var tightRenderer = new SkiaRenderPipeline(null, null, tightBudget, resources, false, null, true, graphPixelChecks: false)
        { SkipKnownEmptyParts = false };
        using var tightRendered = tightRenderer.Render(fullRequest);

        Assert.Empty(tightRendered.ImageEffectDiagnostics);
        Assert.Empty(tightRendered.MaterialDiagnostics);
        Assert.Equal(fullRendered.Pixels.ToArray(), tightRendered.Pixels.ToArray());
        Assert.True(tightBudget.Usage.PeakBytes <= strictBytes, $"收紧后峰值应 <= {strictBytes}，实际 {tightBudget.Usage.PeakBytes}");
        Assert.True(relaxedBudget.Usage.PeakBytes - tightBudget.Usage.PeakBytes >= fullSurfaceBytes * 18,
            $"预期 24 层材质产物收紧显著降低峰值：{relaxedBudget.Usage.PeakBytes} -> {tightBudget.Usage.PeakBytes}");
        Assert.Equal(0, tightBudget.Usage.ActiveSurfaces);
        Assert.Equal(0, tightBudget.Usage.EstimatedBytes);
        Assert.Contains(tightRendered.Pixels.ToArray(), value => value != 0);

        // 同时验证生产默认配置（TightObjectRegions=true + SkipKnownEmptyParts=true）跳过空扫字侧后逐像素一致且峰值进一步下降。
        using var prodBudget = new ImageSurfaceBudgetSession(new() { MaximumBytes = strictBytes });
        using var prodRenderer = new SkiaRenderPipeline(null, null, prodBudget, resources, false, null, true, graphPixelChecks: false);
        using var prodRendered = prodRenderer.Render(fullRequest);
        Assert.Equal(fullRendered.Pixels.ToArray(), prodRendered.Pixels.ToArray());
        Assert.True(prodBudget.Usage.PeakBytes < tightBudget.Usage.PeakBytes,
            $"空扫字侧跳过应进一步降低峰值：{tightBudget.Usage.PeakBytes} -> {prodBudget.Usage.PeakBytes}");
        Assert.Equal(0, prodBudget.Usage.ActiveSurfaces);
    }
}
