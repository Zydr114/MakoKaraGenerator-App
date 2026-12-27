using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class SharedGlowTests : MainCanvasImageEffectsTestBase
{
    private static RenderRequest Adjacent(SkiaRenderPipeline renderer, bool split, long time = 500_000, byte fillAlpha = 255, bool baseGlow = true)
    {
        var line = LyricLine.Create("row", "MM", new(0, 4_000_000), TimingStatus.Edited, split
            ? [LyricToken.Create("a", "M", new(1_000_000, 2_000_000), TimingStatus.Edited),
               LyricToken.Create("b", "M", new(2_000_000, 3_000_000), TimingStatus.Edited)]
            : [LyricToken.Create("a", "MM", new(1_000_000, 3_000_000), TimingStatus.Edited)]);
        RgbaColor fill = new(255, 255, 255, fillAlpha);
        var project = Project.Create("adjacent", Composition.Create(640, 360, FrameRate.Fps30), LyricsDocument.Create([line]),
            styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
            {
                FontFamilyName = "DejaVu Sans", FontSizePx = 110, UnsungColor = fill, SungColor = fill,
                Stroke = null, Shadow = null, Glow = baseGlow ? GlowSpec.Create(new(0, 0, 255), 1, 14, 6) : null,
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
    public void 共享槽保留各字的颜色半径和权重且统一扣除内部()
    {
        using var renderer = new SkiaRenderPipeline();
        var basis = Adjacent(renderer, true);
        var frame = basis.PreparedFrame!;
        GlowValue red = new(new(1, 0, 0, 1), 1, 18, 6);
        GlowValue green = new(new(0, 1, 0, 1), 1, 9, 12);
        byte[] Draw(GlowScope scope, string second = "one", double weight = .3, double shift = 0)
        {
            var prepared = frame.WithTransientStyles([
                new(new("one"), "hash", null, frame.FinalGeometry[0].WithRuby, TextState.Unsung, red, weight, false, "entry", scope),
                new(new(second), "hash", null, frame.FinalGeometry[1].WithRuby, TextState.Unsung, green, .8, false, "entry", scope),
            ], []);
            if (shift != 0) prepared = prepared.WithTextPartitions([], [],
                [new(frame.FinalGeometry[1].Clusters[0].Target, Affine2.Translation(shift, 0))]);
            return Part(renderer, basis with { PreparedFrame = prepared });
        }
        var shared = Draw(GlowScope.Shared);
        var unshared = Draw(GlowScope.PerFamily);
        var separateInstances = Draw(GlowScope.Shared, "two");
        Assert.NotEqual(shared, separateInstances);
        Assert.NotEqual(unshared, separateInstances);
        // 让双精度矩阵不同以拆分轮廓合批，转为 Skia 的 float 时平移归零，保持栅格坐标完全一致。
        Assert.Equal(shared, Draw(GlowScope.Shared, shift: double.Epsilon));
        var full = Draw(GlowScope.Shared, weight: 1);
        var fill = Part(renderer, basis, SceneColorPart.BaseFill);
        int leaks = 0, redPixels = 0, greenPixels = 0;
        for (int i = 0; i < shared.Length; i += 4)
        {
            if (fill[i + 3] == 255)
            {
                if (unshared[i + 1] > 2 || unshared[i + 2] > 2) ++leaks;
                Assert.Equal(0, shared[i + 1] + shared[i + 2]);
                Assert.Equal(0, separateInstances[i + 1] + separateInstances[i + 2]);
            }
            if (shared[i + 1] > 30) ++greenPixels;
            if (shared[i + 2] > 10) ++redPixels;
            Assert.InRange(Math.Abs(shared[i + 2] - .3 * full[i + 2]), 0, 1);
            Assert.Equal(full[i + 1], shared[i + 1]);
        }
        Assert.True(leaks > 0 && redPixels > 100 && greenPixels > 100);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void 共享光槽和交叉淡化在权重端点对透明填充邻字连续无跳变(bool baseGlow)
    {
        using var renderer = new SkiaRenderPipeline();
        var request = Adjacent(renderer, true, fillAlpha: 0, baseGlow: baseGlow);
        var frame = request.PreparedFrame!;
        var a = frame.FinalGeometry[0].WithRuby;
        var b = frame.FinalGeometry[1].WithRuby;
        GlowValue red = new(new(1, 0, 0, 1), 1, 18, 6);
        GlowValue green = new(new(0, 1, 0, 1), 1, 14, 6);

        // 1. GlowScope.Shared: 权重 0 与 0.00001 及省略在最终帧连续
        byte[] RenderShared(double? weightA)
        {
            List<PreparedTransientGlow> lights = [new(new("one"), "hash", null, b, TextState.Unsung, green, .8, false, "entry", GlowScope.Shared)];
            if (weightA is { } w) lights.Insert(0, new(new("one"), "hash", null, a, TextState.Unsung, red, w, false, "entry", GlowScope.Shared));
            using var rendered = renderer.Render(request with { PreparedFrame = frame.WithTransientStyles([.. lights], []) });
            return rendered.Pixels.ToArray();
        }
        var sharedOmitted = RenderShared(null);
        var sharedZero = RenderShared(0);
        var sharedTiny = RenderShared(.00001);
        Assert.Equal(sharedOmitted, sharedZero);
        SkiaTestReadback.AssertRasterDifference(sharedZero, sharedTiny, 1, 0);

        // 2. CrossFadeGlow: 权重 0.99999 与 1.0，以及 0 与 0.00001 在最终帧连续
        byte[] RenderCrossFade(double weightA)
        {
            var prepared = frame.WithTransientStyles([new(new("one"), "hash", null, a, TextState.Unsung, red, weightA, true)], []);
            using var rendered = renderer.Render(request with { PreparedFrame = prepared });
            return rendered.Pixels.ToArray();
        }
        // 端点处仅允许线性转 sRGB 的 1/255 量化误差，不得出现轮廓扣除跳变（原 29/255）
        SkiaTestReadback.AssertRasterDifference(RenderCrossFade(0), RenderCrossFade(.00001), 1, int.MaxValue);
        SkiaTestReadback.AssertRasterDifference(RenderCrossFade(.99999), RenderCrossFade(1), 1, int.MaxValue);
    }

    [Fact]
    public void 单词元按字簇分光等于双词元按字族分光()
    {
        using var renderer = new SkiaRenderPipeline();
        byte[] Draw(bool split, GlowScope scope)
        {
            var basis = Adjacent(renderer, split);
            var frame = basis.PreparedFrame!;
            var lights = frame.FinalGeometry.Select(token => new PreparedTransientGlow(new("one"), "hash", null,
                token.WithRuby, TextState.Unsung, new(new(1, 0, 0, 1), 1, 14, 6), 1, false, "entry", scope));
            return Part(renderer, basis with { PreparedFrame = frame.WithTransientStyles([.. lights], []) });
        }
        var family = Draw(false, GlowScope.PerFamily);
        Assert.Equal(family, Draw(true, GlowScope.Shared));
        var clusters = Draw(false, GlowScope.PerCluster);
        Assert.NotEqual(family, clusters);
        Assert.Equal(clusters, Draw(true, GlowScope.PerFamily));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(.00001)]
    [InlineData(.5)]
    [InlineData(1)]
    [InlineData(1, -2)]
    public void 包含辉光的词元恒等图在任意权重下不引起邻字跳变(double weight, double depth = 0)
    {
        using var identity = Tint("identity", "c");
        var recipe = new SceneCaptureRecipe(false, false, false, false, SceneCaptureRegion.FillAndStroke, IncludeGlow: true);
        using var resources = new SceneImageEffectResources([Program("first", identity, recipe)]);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources);
        var request = Adjacent(renderer, true);
        var tokenA = new ImageEffectTarget.Token(request.PreparedFrame!.FinalGeometry[0].WithRuby);
        var tokenB = new ImageEffectTarget.Token(request.PreparedFrame.FinalGeometry[1].WithRuby);
        if (depth != 0)
            request = request with { PreparedFrame = request.PreparedFrame.WithProjections([
                new(new("depth"), "projection", null, new TextWrite.Transform3D(
                    new TextTarget.Family(tokenA.Target), Transform3D.Translate(0, 0, depth)))]) };
        using var whole = renderer.Render(request);
        var single = Bind("effect-a", tokenA) with { Binding = Bind("effect-a", tokenA).Binding with { Weight = weight } };
        using var oneToken = renderer.Render(Bindings(request, single));
        SkiaTestReadback.AssertRasterDifference(whole.Pixels.ToArray(), oneToken.Pixels.ToArray(), 1, 64);

        var second = Bind("effect-b", tokenB) with { Binding = Bind("effect-b", tokenB).Binding with { Weight = weight } };
        using var bothTokens = renderer.Render(Bindings(request, single, second));
        SkiaTestReadback.AssertRasterDifference(whole.Pixels.ToArray(), bothTokens.Pixels.ToArray(), 1, 64);
    }

    [Theory]
    [InlineData(.00001)]
    [InlineData(1)]
    public void 包含注音与辉光的词元恒等图不引起邻字注音辉光跳变(double weight)
    {
        using var identity = Tint("identity", "c");
        var recipe = new SceneCaptureRecipe(true, false, false, false, SceneCaptureRegion.FillAndStroke, IncludeGlow: true);
        using var resources = new SceneImageEffectResources([Program("first", identity, recipe)]);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources);
        var basis = Adjacent(renderer, true);
        var line = basis.Project.Lyrics.AllLines.Single() with
        {
            RubyAnnotations = [RubyAnnotation.Create("ra", "a", "MM"), RubyAnnotation.Create("rb", "b", "MM")],
        };
        var snapshot = basis.Project with { Lyrics = LyricsDocument.Create([line]) };
        var scene = renderer.GetSceneFrame(snapshot, basis.TimeUs);
        var request = basis with
        {
            Project = snapshot,
            PreparedFrame = new(snapshot, basis.TimeUs, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition), scene, [], []),
        };
        var tokenA = new ImageEffectTarget.Token(request.PreparedFrame.FinalGeometry[0].WithRuby);
        using var whole = renderer.Render(request);
        var single = Bind("effect-a", tokenA) with { Binding = Bind("effect-a", tokenA).Binding with { Weight = weight } };
        using var oneToken = renderer.Render(Bindings(request, single));
        SkiaTestReadback.AssertRasterDifference(whole.Pixels.ToArray(), oneToken.Pixels.ToArray(), 1, 512);
    }

    [Fact]
    public void 只捕获填充的词元恒等图不拆开邻字光源()
    {
        using var identity = Tint("identity", "c");
        var recipe = new SceneCaptureRecipe(false, false, false, false, SceneCaptureRegion.Fill, IncludeGlow: false);
        using var resources = new SceneImageEffectResources([Program("first", identity, recipe)]);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources);
        var request = Adjacent(renderer, true);
        var token = new ImageEffectTarget.Token(request.PreparedFrame!.FinalGeometry[0].WithRuby);
        using var whole = renderer.Render(request);
        using var projected = renderer.Render(Bindings(request, Bind("effect", token)));
        SkiaTestReadback.AssertRasterDifference(whole.Pixels.ToArray(), projected.Pixels.ToArray(), 1, 64);
    }

    [Fact]
    public void 全词元只捕获填充时保留整行共享辉光且无注音仍跳过注音辉光()
    {
        using var identity = Tint("identity", "c");
        var recipe = new SceneCaptureRecipe(false, false, false, false, SceneCaptureRegion.Fill, IncludeGlow: false);
        using var resources = new SceneImageEffectResources([Program("first", identity, recipe)]);
        using var budget = new ImageSurfaceBudgetSession();
        List<SkiaRenderPipeline.ObjectRenderPlan> plans = [];
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources) { ObjectPlanBuilt = plans.Add };
        var request = Adjacent(renderer, true);
        var a = new ImageEffectTarget.Token(request.PreparedFrame!.FinalGeometry[0].WithRuby);
        var b = new ImageEffectTarget.Token(request.PreparedFrame.FinalGeometry[1].WithRuby);
        using var whole = renderer.Render(request);
        using var projected = renderer.Render(Bindings(request, Bind("effect-a", a), Bind("effect-b", b)));
        SkiaTestReadback.AssertRasterDifference(whole.Pixels.ToArray(), projected.Pixels.ToArray(), 1, 64);
        var plan = Assert.Single(plans);
        var baseGlow = Assert.Single(plan.Parts, step => step.Member == plan.Target && step.Part == SceneColorPart.BaseGlow);
        Assert.Equal(SkiaRenderPipeline.ObjectPartKind.Original, baseGlow.Kind);
        Assert.NotNull(baseGlow.GlowExclusions);
        Assert.Empty(baseGlow.GlowExclusions!);
        var rubyGlow = Assert.Single(plan.Parts, step => step.Member == plan.Target && step.Part == SceneColorPart.RubyGlow);
        Assert.Equal(SkiaRenderPipeline.ObjectPartKind.KnownEmpty, rubyGlow.Kind);
        Assert.DoesNotContain(plan.Parts, step => step.Member is ImageEffectTarget.Token && step.Part is SceneColorPart.BaseGlow or SceneColorPart.RubyGlow);
    }

    [Fact]
    public void 词元填充材质保留整行共享辉光()
    {
        var contents = V2RenderPackageHelper.UpgradeToV2(MixedEffectPackageFixture.MaterialContents(
            fallback: new() { ["kind"] = "solid", ["color"] = "#FFFFFFFF" },
            shaderSource: "uniform float amount; uniform shader original; half4 main(float2 p) { return original.eval(p); }"),
            [CapabilityNames.StyleFill]);
        var definition = EffectPackageDefinition.Read(contents);
        using var native = CompiledPackageGraphExports.Compile(definition);
        var handle = native.Resources.GetMaterial("ink");
        var material = (MaterialValue.PackageMaterial)MaterialValue.PackageExport(handle,
            new ParameterValues([new("amount", new ParameterValue.Number(1))]));
        using var resources = new SceneImageEffectResources([], null, [native.CreateMaterialProgram(handle, Bounds)]);
        using var budget = new ImageSurfaceBudgetSession();
        List<SkiaRenderPipeline.ObjectRenderPlan> plans = [];
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources) { ObjectPlanBuilt = plans.Add };
        var request = Adjacent(renderer, true);
        var frame = request.PreparedFrame!;
        var token = frame.FinalGeometry[0];
        var owner = new PreparedMaterialOwner.Script(new("mat-owner"), "mat-hash");
        var withMaterial = request with
        {
            PreparedFrame = frame.WithTextPartitions([], [new(token.BaseOnly, TestStyle.Update(material, material))], [],
                [new(owner, token.BaseOnly, PreparedMaterialSlot.UnsungFill, material),
                 new(owner, token.BaseOnly, PreparedMaterialSlot.SungFill, material)]),
        };
        using var whole = renderer.Render(request);
        using var projected = renderer.Render(withMaterial);
        SkiaTestReadback.AssertRasterDifference(whole.Pixels.ToArray(), projected.Pixels.ToArray(), 1, 64);
        var plan = Assert.Single(plans);
        var baseGlow = Assert.Single(plan.Parts, step => step.Member == plan.Target && step.Part == SceneColorPart.BaseGlow);
        Assert.Equal(SkiaRenderPipeline.ObjectPartKind.Original, baseGlow.Kind);
        Assert.NotNull(baseGlow.GlowExclusions);
        Assert.Empty(baseGlow.GlowExclusions!);
        Assert.DoesNotContain(plan.Parts, step => step.Member is ImageEffectTarget.Token && step.Part is SceneColorPart.BaseGlow or SceneColorPart.RubyGlow);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 词元图按IncludeRuby决定是否拆出注音辉光(bool includeRuby)
    {
        using var identity = Tint("identity", "c");
        var recipe = new SceneCaptureRecipe(includeRuby, false, false, false, SceneCaptureRegion.Fill, IncludeGlow: true);
        using var resources = new SceneImageEffectResources([Program("first", identity, recipe)]);
        using var budget = new ImageSurfaceBudgetSession();
        List<SkiaRenderPipeline.ObjectRenderPlan> plans = [];
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources) { ObjectPlanBuilt = plans.Add };
        var basis = Adjacent(renderer, true);
        var line = basis.Project.Lyrics.AllLines.Single() with
        {
            RubyAnnotations = [RubyAnnotation.Create("ra", "a", "x"), RubyAnnotation.Create("rb", "b", "y")],
        };
        var snapshot = basis.Project with { Lyrics = LyricsDocument.Create([line]) };
        var scene = renderer.GetSceneFrame(snapshot, basis.TimeUs);
        var request = basis with
        {
            Project = snapshot,
            PreparedFrame = new(snapshot, basis.TimeUs, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition), scene, [], []),
        };
        var token = new ImageEffectTarget.Token(request.PreparedFrame.FinalGeometry[0].WithRuby);
        using var _ = renderer.Render(Bindings(request, Bind("effect", token)));
        var plan = Assert.Single(plans);
        var lineBaseGlow = Assert.Single(plan.Parts, step => step.Member == plan.Target && step.Part == SceneColorPart.BaseGlow);
        var lineRubyGlow = Assert.Single(plan.Parts, step => step.Member == plan.Target && step.Part == SceneColorPart.RubyGlow);
        Assert.NotNull(lineBaseGlow.GlowExclusions);
        Assert.NotNull(lineRubyGlow.GlowExclusions);
        Assert.Contains("a", lineBaseGlow.GlowExclusions!);
        Assert.Equal(includeRuby, lineRubyGlow.GlowExclusions!.Contains("a"));
        Assert.Contains(plan.Parts, step => step.Member == token && step.Part == SceneColorPart.BaseGlow);
        Assert.Equal(includeRuby, plan.Parts.Any(step => step.Member == token && step.Part == SceneColorPart.RubyGlow));
    }

    [Fact]
    public void 未连接输出的目标输入不影响无目标词元图替换辉光()
    {
        var shader = new ShaderProgramDefinition("clear.sksl", "half4 main(float2 p) { return half4(0); }",
            ShaderProgramDefinition.RasterProfile, [], []);
        var definition = new ImageGraphDefinition("clear-unused", ImageGraphDefinition.CurrentVersion,
            [new("unused", GraphInputSource.TargetColor, ShaderSurfaceKind.Color, false, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas)],
            [], [new ImageGraphNode.RuntimeShader("out", "clear", ShaderSurfaceKind.Color, [], [],
                new(new GraphExpansion.Literal(0), 0, 0, GraphEdgeMode.Transparent))],
            GraphReference.Node("out"), GraphCoordinateSpace.Canvas, 0, GraphAnchorMode.ColorOnly, GraphCompositeMode.SourceOver);
        using var clear = CompiledImageGraph.Compile(ImageGraphCompiler.Compile(definition, [], [new("clear", shader)]));
        var unusedRecipe = new SceneCaptureRecipe(false, false, false, false, SceneCaptureRegion.Fill, IncludeGlow: false);
        using var resources = new SceneImageEffectResources([Program("first", clear, unusedRecipe)]);
        using var budget = new ImageSurfaceBudgetSession();
        List<SkiaRenderPipeline.ObjectRenderPlan> plans = [];
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources) { ObjectPlanBuilt = plans.Add };
        var request = Adjacent(renderer, false);
        var token = new ImageEffectTarget.Token(Assert.Single(request.PreparedFrame!.FinalGeometry).WithRuby);
        using var rendered = renderer.Render(Bindings(request, Bind("clear-owner", token)));
        Assert.DoesNotContain(rendered.Pixels.ToArray(), value => value != 0);
        var plan = Assert.Single(plans);
        var lineBaseGlow = Assert.Single(plan.Parts, step => step.Member == plan.Target && step.Part == SceneColorPart.BaseGlow);
        Assert.NotNull(lineBaseGlow.GlowExclusions);
        Assert.Contains("a", lineBaseGlow.GlowExclusions!);
        Assert.Equal(SkiaRenderPipeline.ObjectPartKind.KnownEmpty, lineBaseGlow.Kind);
    }

    [Fact]
    public void 词元图选择参数缺失在规划辉光归属时归属到真实图实例()
    {
        var shader = new ShaderProgramDefinition("pass.sksl", "uniform shader color; half4 main(float2 p) { return color.eval(p); }",
            ShaderProgramDefinition.RasterProfile, [], [new("color", ShaderSurfaceKind.Color)]);
        var choiceInput = new GraphInputDefinition("color", GraphInputSource.TargetColor, ShaderSurfaceKind.Color, true,
            GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas, choiceParameter: "mode",
            choices: [KeyValuePair.Create("target", GraphInputSource.TargetColor)]);
        var definition = new ImageGraphDefinition("choice-graph", ImageGraphDefinition.CurrentVersion,
            [choiceInput], ["mode"], [new ImageGraphNode.RuntimeShader("out", "pass", ShaderSurfaceKind.Color, [],
                [new("color", GraphReference.Input("color"))], new(new GraphExpansion.Literal(0), 0, 0, GraphEdgeMode.Transparent))],
            GraphReference.Node("out"), GraphCoordinateSpace.Canvas, 0, GraphAnchorMode.ColorOnly, GraphCompositeMode.SourceOver);
        using var choiceGraph = CompiledImageGraph.Compile(ImageGraphCompiler.Compile(definition,
            [new EffectParameterConstraint.Choice("mode", ["target"])], [new("pass", shader)]));
        using var identity = Tint("identity", "c");
        using var resources = new SceneImageEffectResources([
            Program("first", choiceGraph, Fill),
            Program("last", identity, Fill),
        ]);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources);
        var request = Adjacent(renderer, true);
        var tokenA = new ImageEffectTarget.Token(request.PreparedFrame!.FinalGeometry[0].WithRuby);
        var tokenB = new ImageEffectTarget.Token(request.PreparedFrame.FinalGeometry[1].WithRuby);
        // 把合法绑定放在后面，确保 PlanObjectBase 结束时的 owner 不是故障图实例。
        var error = Assert.Throws<EffectFailureException>(() => renderer.Render(Bindings(request,
            Bind("bad-choice-owner", tokenA, "first"), Bind("good-owner", tokenB, "last"))));
        Assert.Equal("bad-choice-owner", error.InstanceId.Value);
        Assert.Equal("GraphParameterTypeMismatch", error.Code);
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
