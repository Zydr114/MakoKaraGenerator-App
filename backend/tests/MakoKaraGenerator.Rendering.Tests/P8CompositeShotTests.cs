using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.TestSupport;
using Fixture = MakoKaraGenerator.Rendering.Tests.BaseMaterialPackageFixture;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>增强计划 §14。三个独立脚本包共享真实装载；从网格与材质读取实际输出，不使用脚本日志。</summary>
public sealed class P8CompositeShotTests
{
    private const long StartUs = 10_000_000, HideUs = 10_800_000, EndUs = 11_200_000, JumpUs = 10_950_000;

    [Fact]
    public async Task CompositeShotKeepsAgeAndMaterialTimeAcrossHideSeekReverseAndReopen()
    {
        var snapshot = Snapshot();
        var compiled = await Fixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        Assert.Equal(3, compiled.Packages.Length);
        var factory = Fixture.Factory(snapshot, compiled);
        await using var session = await factory.CreateAsync(snapshot);
        // 首次请求就在退场区间，宿主没有播放到隐藏时刻的机会。
        var direct = await Fixture.Prepare(session, snapshot, JumpUs);
        var old = Assert.Single(direct.Scene.Lines, line => line.ExitReplica is not null);
        var next = Assert.Single(direct.Scene.Lines, line => line.ExitReplica is null);
        Assert.Equal("old", old.Frame.Line!.Id);
        Assert.Equal("new", next.Frame.Line!.Id);
        Assert.Equal(HideUs, old.ExitReplica!.HideTimeUs);
        Assert.NotEqual(old.BindingId, next.BindingId);
        Assert.Equal(950_000, Check(direct));
        var entry = Assert.Single(direct.LineTransforms);
        Assert.Equal(next.BindingId, entry.Target.BindingId.Value);
        Assert.Equal(15, entry.LocalMatrix.Ty, 6);
        var firstMesh = Assert.Single(direct.Replacements).Mesh;
        foreach (long time in new[] { EndUs, EndUs - 1, JumpUs, HideUs, HideUs - 1, StartUs, StartUs - 1, 9_050_000, JumpUs })
        {
            var frame = await Fixture.Prepare(session, snapshot, time);
            Assert.Equal(time is >= StartUs and < EndUs ? time - StartUs : -1, Check(frame));
            if (time == 9_050_000)
                Assert.Equal("old", Assert.Single(frame.LineTransforms).Target.LineId.Value);
            if (time == JumpUs) AssertReplay(frame);
        }
        await using var reopened = await factory.CreateAsync(snapshot);
        var fresh = await Fixture.Prepare(reopened, snapshot, JumpUs);
        Assert.Equal(950_000, Check(fresh));
        AssertReplay(fresh);

        void AssertReplay(PreparedRenderFrame frame)
        {
            var mesh = Assert.Single(frame.Replacements).Mesh;
            Assert.Equal(firstMesh.Vertices.ToArray(), mesh.Vertices.ToArray());
            Assert.Equal(firstMesh.Indices.ToArray(), mesh.Indices.ToArray());
            Assert.Equal(direct.LineTransforms.ToArray(), frame.LineTransforms.ToArray());
        }

        long Check(PreparedRenderFrame frame)
        {
            var current = frame.TimeUs;
            var previous = frame.Scene.Lines.SingleOrDefault(l => l.Frame.Line!.Id == "old");
            var live = frame.Scene.Lines.SingleOrDefault(l => l.Frame.Line!.Id == "new");
            Assert.Equal(current < EndUs, previous is not null);
            Assert.Equal(current >= HideUs, live is not null);
            Assert.Equal(current is >= HideUs and < EndUs, previous?.ExitReplica is not null);
            if (previous is not null) Assert.Equal(old.BindingId, previous.BindingId);
            if (live is not null) Assert.Equal(next.BindingId, live.BindingId);
            Assert.NotEmpty(frame.Materials);
            Assert.Equal(frame.FinalGeometry.Length, frame.Materials.Length);
            foreach (var token in frame.FinalGeometry)
            {
                var material = Assert.Single(frame.Materials, item => item.Target == new ImageEffectTarget.Token(token.WithRuby));
                Assert.Equal("metal", material.InstanceId!.Value.Value);
                Assert.Equal(PreparedMaterialSlot.SungFill, material.Slot);
                // 高光相位由实际材质 uniform 的参数驱动。副本冻结的是布局，不能冻结着色时刻。
                Assert.Equal(current, (long)Math.Round(material.Material.Parameters.GetNumber("amount") * 20_000_000));
                Assert.NotNull(Assert.Single(frame.TokenStyles, t => t.Target == token.WithRuby).Update.Wipe?.Highlight);
            }
            if (current is < StartUs or >= EndUs)
            {
                Assert.Empty(frame.Replacements);
                return -1;
            }
            var shard = Assert.Single(frame.Replacements);
            Assert.Equal("shatter", shard.InstanceId.Value);
            Assert.Equal(old.BindingId, shard.BindingId.Value);
            Assert.Equal(TextSurfaceParts.All, shard.Parts);
            Assert.Contains(shard.Clusters, c => c.RubyId.HasValue);
            Assert.Contains(shard.Clusters, c => !c.RubyId.HasValue);
            Assert.Equal(8, shard.Mesh.Vertices.Length);
            // 左切片每秒向左 100 个逻辑像素，以实际顶点位移还原年龄。
            return (long)Math.Round((shard.Bounds.Left - shard.Mesh.Vertices[0].Position.X) * 10_000);
        }
    }

    internal static ProjectSnapshot Snapshot(bool shutter = false)
    {
        var entry = Controller("entry", EntrySource, "line", ["line.affine"]);
        var metal = MixedEffectPackageFixture.MaterialContents(manifest =>
        {
            manifest["packageId"] = "mako.shot.metal";
            manifest["requires"] = new JsonArray("style.fill", "style.wipe");
        }, controllerSource: MetalSource, shaderSource: MetalShader);
        var shatter = Controller("shatter", ShatterSource, "tokenFamily",
            ["line.exit", "visuals.textSurface", "visuals.replacement"], EndUs - HideUs);
        var first = LyricLine.Create("old", "AB", new(9_000_000, HideUs), TimingStatus.Edited,
            [LyricToken.Create("old-token", "AB", new(9_000_000, HideUs), TimingStatus.Edited)]) with
            { RubyAnnotations = [RubyAnnotation.Create("old-reading", "old-token", "ab")] };
        var second = LyricLine.Create("new", "CD", new(HideUs, 13_000_000), TimingStatus.Edited,
            [LyricToken.Create("new-token", "CD", new(HideUs, 13_000_000), TimingStatus.Edited)]);
        var project = Project.Create("P8 composite shot", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 14_000_000)
            with { MotionBlur = new() { Enabled = shutter } },
            LyricsDocument.Create([first, second]), styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
            { FontFamilyName = "DejaVu Sans", FontSizePx = 68, Stroke = null, Shadow = null, Glow = null }));
        return ProjectSnapshot.FromProject(project with
        {
            Effects = new([entry, metal, shatter], [Instance("entry", entry), Instance("metal", metal),
                Instance("shatter", shatter) with { Binding = new(ProjectEffectBindingKind.Lines, ids: ["old"]) }]),
        });
    }

    private static ProjectEffectInstance Instance(string id, EffectPackageContents package) => new()
    {
        Id = id, Name = id, PackageId = package.PackageId, Revision = package.Revision, ExportId = "controller",
    };

    private static EffectPackageContents Controller(string id, string source, string target, JsonArray capabilities, long exitUs = 0)
    {
        var files = new Dictionary<string, byte[]>(StringComparer.Ordinal) { ["src/PackEffect.cs"] = Encoding.UTF8.GetBytes(source) };
        var manifest = EffectPackageFixture.Manifest(files);
        manifest["packageId"] = "mako.shot." + id;
        manifest["requires"] = capabilities;
        manifest["lineExit"]!["durationUs"] = exitUs;
        manifest["parameters"] = new JsonArray();
        var controller = manifest["exports"]![0]!;
        controller["id"] = "controller";
        controller["parameters"] = new JsonArray();
        controller["bindingKinds"] = new JsonArray("project", "lines");
        controller["outputs"]![0]!["target"] = target;
        controller["outputs"]![0]!["requires"] = new JsonArray();
        return EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files));
    }

    private const string EntrySource = """
        using MakoKaraGenerator.Scripting;
        using MakoKaraGenerator.Scripting.V2;
        public sealed class PackEffect : IPureKaraokeEffect
        {
            public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;
            public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
            {
                foreach (var load in frame.LineLoads)
                {
                    long elapsed = frame.TimeUs - (load.Target.LineId.Value == "old" ? 9000000L : 10800000L);
                    if (elapsed >= 0 && elapsed < 300000)
                        output.AppendTransform(load.Target, Affine2.Translation(0, 30 * (1 - elapsed / 300000.0)));
                }
            }
        }
        """;

    private const string MetalSource = """
        using MakoKaraGenerator.Scripting;
        using MakoKaraGenerator.Scripting.V2;
        public sealed class PackEffect : IPureKaraokeEffect
        {
            public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;
            public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
            {
                var metal = MaterialValue.PackageExport(frame.Resources.GetMaterial("ink"),
                    new([new("amount", new ParameterValue.Number(frame.TimeUs / 20000000.0))]));
                foreach (var token in frame.Geometry)
                {
                    output.SetWipe(token.WithRuby, new WipeValue(.25, new WipeHighlightValue(new(1, .95, .72, 1))));
                    output.SetFill(token.WithRuby, TextState.Sung, metal);
                }
            }
        }
        """;

    private const string MetalShader = """
        uniform float amount;
        uniform shader original;
        half4 main(float2 p) {
            half a = original.eval(p).a;
            float band = 0.5 + 0.5 * cos(p.y * 0.19 + p.x * 0.04 - amount * 96.0);
            half3 silver = mix(half3(0.12,0.18,0.32), half3(0.95,0.99,1.0), half(band));
            return half4(silver * a, a);
        }
        """;

    private const string ShatterSource = """
        using MakoKaraGenerator.Scripting;
        using MakoKaraGenerator.Scripting.V2;
        public sealed class PackEffect : IPureKaraokeEffect, IPureVisualEffect
        {
            public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;
            public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
            {
                if (frame.TimeUs < 10000000) return;
                foreach (var token in frame.Geometry) output.RequestReplacement(token.WithRuby);
            }
            public void EvaluateVisuals(in VisualFrame frame, PreparedEffect data, VisualOutput output)
            {
                double shift = (frame.TimeUs - 10000000) / 10000.0;
                var white = new ColorRgba(1,1,1,1);
                foreach (var target in frame.Replacements.GrantedTargets)
                {
                    var surface = frame.TextSurfaces.Get(target, TextSurfaceParts.All);
                    var r = surface.Bounds;
                    double a = r.Left - shift, b = r.Center.X - shift, c = r.Center.X + shift, d = r.Right + shift;
                    var mesh = new Mesh2D([
                        new(new(a,r.Top),new(0,0),white), new(new(b,r.Top),new(.5,0),white),
                        new(new(a,r.Bottom),new(0,1),white), new(new(b,r.Bottom),new(.5,1),white),
                        new(new(c,r.Top),new(.5,0),white), new(new(d,r.Top),new(1,0),white),
                        new(new(c,r.Bottom),new(.5,1),white), new(new(d,r.Bottom),new(1,1),white)],
                        [0,1,3, 0,3,2, 4,5,7, 4,7,6]);
                    output.ReplaceWithMesh(target, mesh, surface);
                }
            }
        }
        """;
}
