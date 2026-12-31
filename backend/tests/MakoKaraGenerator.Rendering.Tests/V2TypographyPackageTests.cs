using System.Collections.Immutable;
using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Projection;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class V2TypographyPackageTests
{
    private static string Mono => OperatingSystem.IsWindows() ? "Consolas" : "DejaVu Sans Mono";

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 换字体沿用原字号与布局且停止写入即恢复(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var reference = new SkiaSceneGeometry();
        var middle = Assert.Single(reference.GetSceneFrame(Snapshot(), 1_000_000).TokenGeometries[1].Clusters);
        double before = middle.ShapeSource!(middle.Target.UnitIndex).Outline!.Bounds.Width;
        double after = middle.FontShapeSource!(middle.Target.UnitIndex, Mono).Outline!.Bounds.Width;
        Assert.NotEqual(before, after);
        var snapshot = Snapshot(Package("demo.switch", """
            foreach (var c in frame.Clusters)
                if (c.Target.UnitIndex == 1 && frame.TimeUs >= 1500000 && frame.GetTypography(c.Target)?.FontSizePx == 64)
                    output.SetFontFamily(c.Target, "MONO");
            """.Replace("MONO", Mono, StringComparison.Ordinal),
            visual: FormattableString.Invariant($"""
                var target = frame.FinalGeometry.Tokens[1].Clusters[0].Target;
                double expected = frame.TimeUs >= 1500000 ? {after:R} : {before:R};
                if (!frame.TryGetDrawnOutline(target, out var outline) || System.Math.Abs(outline.Bounds.Width - expected) > 0.001)
                    throw new System.InvalidOperationException("Wrong drawn outline");
                """)));
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, null, false, device, false);
        var original = await BaseMaterialPackageFixture.Prepare(source, snapshot, 1_000_000);
        var changed = await BaseMaterialPackageFixture.Prepare(source, snapshot, 2_000_000);
        var again = await BaseMaterialPackageFixture.Prepare(source, snapshot, 1_000_000);
        Assert.Empty(original.ClusterFonts);
        Assert.Empty(again.ClusterFonts);
        var (target, family) = Assert.Single(changed.ClusterFonts);
        Assert.Equal(1, target.UnitIndex);
        Assert.Equal(Mono, family);
        Assert.Equal(original.FinalGeometry.Select(t => t.BaseGeometry.AdvanceBounds),
            changed.FinalGeometry.Select(t => t.BaseGeometry.AdvanceBounds));
        Assert.Equal(original.FinalLineGeometry[0].BaseGeometry.InkBounds, changed.FinalLineGeometry[0].BaseGeometry.InkBounds);
        var baseline = Render(original);
        Assert.False(baseline.AsSpan().SequenceEqual(Render(changed)));
        Assert.Equal(baseline, Render(again));

        byte[] Render(PreparedRenderFrame frame)
        {
            using var pixels = renderer.Render(RenderRequest.At(snapshot, frame.TimeUs) with { PreparedFrame = frame, TransparentBackground = true });
            return pixels.PixelMemory.ToArray();
        }
    }

    [Fact]
    public async Task 全部实例的静态声明先于最早的布局查询且逐属性合并()
    {
        var snapshot = Snapshot(
            Package("demo.query", """
                foreach (var c in frame.Clusters)
                {
                    if (c.Target.TokenId.Value != "middle") continue;
                    if (frame.GetTypography(c.Target)?.FontSizePx != 96)
                        throw new System.InvalidOperationException("Wrong layout size");
                    output.SetFontFamily(c.Target, "DYNAMIC");
                }
                """.Replace("DYNAMIC", TestFonts.LigatureFfi, StringComparison.Ordinal),
                declare: """
                    var basis = source.Indexes.Layout.GetBaseAt(1000000, new SourceFilter.Project());
                    if (basis.Tokens[1].BaseGeometry.AdvanceBounds.Height <= basis.Tokens[0].BaseGeometry.AdvanceBounds.Height)
                        throw new System.InvalidOperationException("Declare saw the unmodified line");
                    """),
            Package("demo.size", "", """
                foreach (var t in source.Tokens)
                    if (t.Text == "i") output.Set(t.Id, fontSizePx: 96);
                """),
            Package("demo.family", "", """
                foreach (var t in source.Tokens)
                    if (t.Text == "i") output.Set(t.Id, "MONO");
                """.Replace("MONO", Mono, StringComparison.Ordinal)));
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join(Environment.NewLine, compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var frame = await BaseMaterialPackageFixture.Prepare(source, snapshot);
        var units = frame.FinalGeometry.Select(t => Assert.Single(t.Clusters)).ToArray();
        Assert.Equal([64f, 96f, 64f], units.Select(c => c.Typography!.FontSizePx));
        Assert.Equal(Mono, units[1].Typography!.FontFamilyName);
        Assert.Equal(units[1].Target, Assert.Single(frame.ClusterFonts).Key);
        Assert.Empty(frame.ConflictDiagnostics);
        Assert.Same(snapshot, frame.Snapshot);
        Assert.Null(snapshot.Lyrics.AllLines.Single().Tokens[1].StyleOverride);
        Assert.Equal(96f, frame.Scene.Lines[0].Content.Lyric!.Tokens[1].StyleOverride!.FontSizePx);
    }

    [Fact]
    public async Task 字幕只执行混合导出的逐帧输出且不调用空歌词排版()
    {
        var package = Package("demo.mixed", """
            foreach (var c in frame.Clusters)
                output.SetFontFamily(c.Target, "MONO");
            """.Replace("MONO", Mono, StringComparison.Ordinal),
            layout: "throw new System.InvalidOperationException();");
        var project = TextPresentationTests.CaptionProject(Snapshot().Lyrics);
        var attached = TextPresentationTests.Attach(project, package, "scale");
        var instance = Assert.Single(attached.Effects.Instances) with { Subscription = new("project") };
        var snapshot = ProjectSnapshot.FromProject(attached with { Effects = new([package], [instance]) });
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var frame = await BaseMaterialPackageFixture.Prepare(source, snapshot, 500_000);
        Assert.NotEmpty(frame.ClusterFonts);
        Assert.All(frame.ClusterFonts, pair => Assert.StartsWith("caption/title/", pair.Key.TokenId.Value));
    }

    [Fact]
    public async Task 片头字幕未产生连字时仍保留效果包声明的歌词字体和字号()
    {
        var snapshot = Snapshot(Package("demo.caption", "", $$"""
            output.Set(new TokenId("middle"), "{{Mono}}", 96);
            """));
        snapshot = snapshot with { LyricPresentation = TextPresentationTests.CaptionProject(snapshot.Lyrics).LyricPresentation };
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        // 与正式会话一致，字幕预测量和逐帧布局使用同一个几何提供者。
        var factory = compiled.CreateFactory(static () => new SkiaSceneGeometry());
        await using var source = await factory.CreateAsync(snapshot);
        foreach (long time in new[] { 500_000L, 2_000_000L })
        {
            var frame = await BaseMaterialPackageFixture.Prepare(source, snapshot, time);
            Assert.Equal(time < 1_000_000 ? 2 : 0, frame.Scene.Lines.Count(line => line.RichText is not null));
            var middle = Assert.Single(frame.FinalGeometry, token => token.WithRuby.TokenId.Value == "middle");
            var typography = Assert.Single(middle.Clusters).Typography!;
            Assert.Equal(Mono, typography.FontFamilyName);
            Assert.Equal(96f, typography.FontSizePx);
            Assert.Same(snapshot, frame.Snapshot);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 歌词排版沿用实际字幕连字边界且预览续接颜色不复用旧快照(bool delegateMeasurement)
    {
        var snapshot = Snapshot(Package("demo.caption", "", """output.Set(new TokenId("middle"), fontSizePx: 96);"""));
        var tree = TextPresentationTests.CaptionProject(snapshot.Lyrics).LyricPresentation;
        var title = tree.FindNode("title")!;
        ProjectSnapshot WithColor(RgbaColor color)
        {
            var block = title with
            {
                StyleOverride = title.StyleOverride! with { FontFamilyName = TestFonts.LigatureFfi, UnsungColor = color },
                TextBlock = title.TextBlock! with { Rows = [new() { Id = "test", Spans = [new() { Id = "s", Text = "office" }] }] },
            };
            return snapshot with { LyricPresentation = tree with { Nodes = tree.Nodes.Replace(title, block) } };
        }

        var compiled = await BaseMaterialPackageFixture.Compile(WithColor(RgbaColor.White));
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        var factory = compiled.CreateFactory(() => delegateMeasurement ? new DeferredGeometry() : new SkiaSceneGeometry());
        var cache = new PreviewProjectionCache();
        foreach (var color in new[] { RgbaColor.White, RgbaColor.Black })
        {
            var input = WithColor(color);
            using var binding = cache.Bind(input, "caption", colorContinuation: color == RgbaColor.Black);
            await using var source = await factory.CreateAsync(input);
            var frame = await BaseMaterialPackageFixture.Prepare(source, input, 500_000);
            var caption = Assert.Single(frame.Scene.Lines, line => line.RichText is not null);
            Assert.Equal(["o", "ffi", "c", "e"], caption.Content.Tokens.Select(token => token.Text));
            Assert.Equal(color, caption.Content.Resolution!.Style.UnsungColor);
            var middle = Assert.Single(frame.FinalGeometry, token => token.WithRuby.TokenId.Value == "middle");
            Assert.Equal(96f, Assert.Single(middle.Clusters).Typography!.FontSizePx);
            Assert.Same(input, frame.Snapshot);
            Assert.Equal(6, Assert.Single(TextPresentationCatalog.For(input).Rows).Line.Tokens.Length);
        }
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task 同轮排版仅在字幕测量一致时复用歌词视图且不跨代次(bool captions, bool measured)
    {
        var snapshot = Snapshot(Package("demo.batch", "", """output.Set(new TokenId("middle"), fontSizePx: 96);"""));
        if (captions) snapshot = snapshot with { LyricPresentation = TextPresentationTests.CaptionProject(snapshot.Lyrics).LyricPresentation };
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        List<DeferredGeometry> providers = [];
        var factory = compiled.CreateFactory(() =>
        {
            var provider = measured ? new MeasuredGeometry() : new DeferredGeometry();
            providers.Add(provider);
            return provider;
        });
        var cache = new PreviewProjectionCache();
        async Task<ProjectSnapshot> Query()
        {
            await using var session = await factory.CreateAsync(snapshot);
            var frame = await BaseMaterialPackageFixture.Prepare(session, snapshot, 500_000);
            Assert.Same(snapshot, frame.Snapshot);
            var middle = Assert.Single(frame.FinalGeometry, token => token.WithRuby.TokenId.Value == "middle");
            Assert.Equal(96f, Assert.Single(middle.Clusters).Typography!.FontSizePx);
            return Assert.IsType<ProjectSnapshot>(providers[^1].LastSnapshot);
        }

        ProjectSnapshot first;
        using (cache.Bind(snapshot, "batch"))
        {
            first = await Query();
            var second = await Query();
            Assert.Equal(!captions || measured, ReferenceEquals(first, second));
            Assert.NotSame(providers[0], providers[1]);
        }
        using (cache.Bind(snapshot, "batch", colorContinuation: true))
            Assert.NotSame(first, await Query());
    }

    // 模拟只能逐帧交给内部 Skia 布局、自己无法预先确定字簇边界的几何后端。
    private class DeferredGeometry : ILineGeometryProvider, IDisposable
    {
        protected readonly SkiaSceneGeometry Geometry = new();
        public LineRenderGeometry? GetLineGeometry(ProjectSnapshot snapshot, string lineId) => Geometry.GetLineGeometry(snapshot, lineId);
        internal ProjectSnapshot? LastSnapshot { get; private set; }
        public SceneFrame GetSceneFrame(ProjectSnapshot snapshot, long timeUs, string? editingLineId = null)
        {
            LastSnapshot = snapshot;
            return Geometry.GetSceneFrame(snapshot, timeUs, editingLineId);
        }
        public void Dispose() => Geometry.Dispose();
    }

    private sealed class MeasuredGeometry : DeferredGeometry, ITextClusterProvider
    {
        public ImmutableArray<(int Start, int End)> GetIndivisibleRanges(TextLinePresentation row)
            => ((ITextClusterProvider)Geometry).GetIndivisibleRanges(row);
    }

    [Fact]
    public async Task 工程订阅不扩大排版绑定且仅报告实际发生冲突的属性()
    {
        var snapshot = Snapshot(
            Package("demo.first", "", """
                foreach (var t in source.Tokens)
                    if (t.Text == "i") output.Set(t.Id, fontSizePx: 72);
                """),
            Package("demo.last", "", """
                if (source.Tokens.Length != 1 || source.Tokens[0].Text != "i")
                    throw new System.InvalidOperationException("Wrong output scope");
                output.Set(source.Tokens[0].Id, fontSizePx: 96);
                """));
        var line = snapshot.Lyrics.AllLines.Single();
        var manual = line.Tokens[1] with { StyleOverride = new() { FontFamilyName = Mono, FontSizePx = 52 } };
        var effects = snapshot.Effects;
        var bound = effects.Instances[1] with
        {
            Binding = new(ProjectEffectBindingKind.Tokens, ids: ["middle"]),
            Subscription = new("project"),
        };
        snapshot = snapshot with
        {
            Lyrics = LyricsDocument.Create([line with { Tokens = line.Tokens.SetItem(1, manual) }]),
            Effects = new(effects.Packages, [effects.Instances[0], bound]),
        };
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var frame = await BaseMaterialPackageFixture.Prepare(source, snapshot);
        var middle = frame.FinalGeometry[1];
        var typography = Assert.Single(middle.Clusters).Typography!;
        Assert.Equal(96f, typography.FontSizePx);
        Assert.Equal(Mono, typography.FontFamilyName);
        Assert.Equal(52f, snapshot.Lyrics.AllLines.Single().Tokens[1].StyleOverride!.FontSizePx);
        var conflict = Assert.Single(frame.ConflictDiagnostics);
        Assert.Equal("ConfigureTypography", conflict.Stage);
        Assert.Equal("FontSizePx", conflict.Property);
        Assert.Equal("demo.first", conflict.Previous.InstanceId.Value);
        Assert.Equal("demo.last", conflict.Effective.InstanceId.Value);
        Assert.Equal(middle.BaseGeometry.DrawUnits, conflict.DrawUnits);
    }

    [Fact]
    public async Task 声明阶段拒绝非源目标且不会泄漏此前写入()
    {
        var snapshot = Snapshot(Package("demo.invalid", "", """
            output.Set(source.Tokens[0].Id, fontSizePx: 98);
            output.Set(new TokenId("outside"), fontSizePx: 82);
            """));
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded);
        var error = await Assert.ThrowsAsync<EffectFailureException>(async () =>
        {
            await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        });
        Assert.Equal("ConfigureTypography", error.Stage);
        Assert.Equal("TargetOutsideBinding", error.Code);
        Assert.Null(snapshot.Lyrics.AllLines.Single().Tokens[0].StyleOverride);
    }

    private static ProjectSnapshot Snapshot(params EffectPackageContents[] packages)
    {
        var line = LyricLine.Create("line", "AiZ", new(0, 5_000_000), TimingStatus.Confirmed,
            [LyricToken.Create("a", "A"), LyricToken.Create("middle", "i"), LyricToken.Create("z", "Z")]);
        var project = Project.Create("fonts", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 5_000_000),
            LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
            { FontFamilyName = TestFonts.LigatureFfi, FontSizePx = 64, Stroke = null, Shadow = null, Glow = null,
                UnsungColor = RgbaColor.White, SungColor = RgbaColor.White }));
        return ProjectSnapshot.FromProject(project with
        {
            Effects = new([.. packages], [.. packages.Select(p => new ProjectEffectInstance
            {
                Id = p.PackageId, Name = p.Name, PackageId = p.PackageId, Revision = p.Revision,
                ExportId = "scale", Seed = 1, Parameters = EffectParameterOverrides.Parse("{}"),
            })]),
        });
    }

    private static EffectPackageContents Package(string id, string evaluate, string? layout = null, string declare = "", string? visual = null,
        string capability = "cluster.font", bool omitOutput = false)
    {
        var files = EffectPackageFixture.Files();
        string? method = layout is null ? null : "public void ConfigureTypography(TypographyContext source, TypographyOutput output) { " + layout + " }";
        files["src/PackEffect.cs"] = Encoding.UTF8.GetBytes($$"""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed class PackEffect : IPureKaraokeEffect{{(method is null ? "" : ", ITokenTypographyEffect")}}{{(visual is null ? "" : ", IPureVisualEffect")}}
            {
                {{method}}
                {{(visual is null ? "" : "public void EvaluateVisuals(in VisualFrame frame, PreparedEffect data, VisualOutput output) { " + visual + " }")}}
                public PreparedEffect Declare(DeclareContext source) { {{declare}} return PreparedEffect.Empty; }
                public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
                {
                    {{evaluate}}
                }
            }
            """);
        var manifest = EffectPackageFixture.Manifest(files);
        manifest["packageId"] = id;
        manifest["sdkVersion"] = "2.10.7";
        manifest["requires"] = new JsonArray(capability, "typography.read");
        if (omitOutput) manifest["requires"]!.AsArray().Add("cluster.opacity");
        if (visual is not null) manifest["requires"]!.AsArray().Add("geometry.outline");
        var controller = manifest["exports"]![0]!;
        controller["bindingKinds"] = new JsonArray("project", "tokens");
        controller["outputs"] = new JsonArray(new JsonObject
        {
            ["id"] = "font", ["target"] = "cluster", ["kind"] = "StyleModulation", ["requires"] = new JsonArray(omitOutput ? "typography.read" : capability),
            ["dependsOn"] = new JsonArray(),
        });
        if (layout is not null)
        {
            manifest["requires"]!.AsArray().Add("token.typography");
            controller["outputs"]!.AsArray().Add(new JsonObject
            {
                ["id"] = "layout", ["target"] = "baseToken", ["kind"] = "StyleModulation",
                ["requires"] = new JsonArray("token.typography"), ["dependsOn"] = new JsonArray(),
            });
        }
        return EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files));
    }
}
