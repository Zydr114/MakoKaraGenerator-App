using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class V2TextOpacityPackageTests
{
    [Fact]
    public async Task 两包在同一装载按调用顺序累乘且重采样不沿用上一帧()
    {
        var snapshot = Snapshot(Package("demo.first"), Package("demo.last"));
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var renderer = new SkiaRenderPipeline();
        byte[]? reference = null;
        foreach (long time in new long[] { 2_000_000, 1_000_000, 2_000_000 })
        {
            var frame = await BaseMaterialPackageFixture.Prepare(source, snapshot, time);
            var token = Assert.Single(frame.FinalGeometry);
            var line = Assert.Single(frame.FinalLineGeometry).Target;
            var first = token.Clusters[0].Target;
            Assert.Equal(.25, frame.GetLineOpacity(line));
            Assert.Equal(time == 2_000_000 ? .0625 : 0, frame.GetClusterOpacity(first));
            Assert.Equal(1, frame.GetClusterOpacity(token.Clusters[1].Target));
            Assert.Empty(frame.ConflictDiagnostics);
            using var actual = renderer.Render(RenderRequest.At(snapshot, time) with { PreparedFrame = frame, TransparentBackground = true });
            if (reference is null) reference = actual.PixelMemory.ToArray();
            else if (time == 2_000_000) Assert.Equal(reference, actual.PixelMemory.ToArray());
            else Assert.False(actual.PixelMemory.Span.SequenceEqual(reference));
        }
    }

    [Theory]
    [InlineData("cluster")]
    [InlineData("line")]
    public async Task 即使具备能力也不能写未声明的目标(string missing)
    {
        var snapshot = Snapshot(Package("demo.denied", missing));
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded);
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var error = await Assert.ThrowsAsync<EffectFailureException>(async () => await BaseMaterialPackageFixture.Prepare(source, snapshot));
        Assert.Equal("UndeclaredPackageOutput", error.Code);
        Assert.Equal("ComposeOutputs", error.Stage);
    }

    [Theory]
    [InlineData("2.0.0")]
    [InlineData("2.1.8")]
    public void 旧次版本不得声明新能力(string version)
    {
        Assert.Equal("PackageCapabilityUnsupported", Assert.Throws<EffectPackageException>(() =>
            Package("demo.old", version: version)).Code);
    }

    private static ProjectSnapshot Snapshot(params EffectPackageContents[] packages)
    {
        var line = LyricLine.Create("line", "MM", new(0, 5_000_000), TimingStatus.Confirmed,
            [LyricToken.Create("token", "MM", new(1_000_000, 3_000_000), TimingStatus.Confirmed)]);
        var project = Project.Create("opacity", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 5_000_000),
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

    private static EffectPackageContents Package(string id, string? missing = null, string version = "2.2.0")
    {
        var files = EffectPackageFixture.Files();
        files["src/PackEffect.cs"] = Encoding.UTF8.GetBytes("""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed class PackEffect : IPureKaraokeEffect
            {
                public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;
                public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
                {
                    foreach (var load in frame.LineLoads) output.MultiplyOpacity(load.Target, .5);
                    foreach (var cluster in frame.Clusters)
                        if (cluster.Target.UnitIndex == 0)
                        {
                            output.MultiplyOpacity(cluster.Target, frame.TimeUs < 1500000 ? 0 : .5);
                            output.MultiplyOpacity(cluster.Target, .5);
                        }
                }
            }
            """);
        var manifest = EffectPackageFixture.Manifest(files);
        manifest["packageId"] = id;
        manifest["sdkVersion"] = version;
        manifest["requires"] = new JsonArray("cluster.opacity", "line.opacity");
        var controller = manifest["exports"]![0]!;
        controller["bindingKinds"] = new JsonArray("project");
        var outputs = new JsonArray();
        foreach (string target in new[] { "cluster", "line" })
            if (target != missing) outputs.Add(new JsonObject
            {
                ["id"] = target, ["target"] = target, ["kind"] = "StyleModulation", ["requires"] = new JsonArray(target + ".opacity"),
                ["dependsOn"] = new JsonArray(),
            });
        controller["outputs"] = outputs;
        return EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files));
    }
}
