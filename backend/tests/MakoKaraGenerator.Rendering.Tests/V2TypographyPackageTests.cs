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

public sealed class V2TypographyPackageTests
{
    private static string Mono => OperatingSystem.IsWindows() ? "Consolas" : "DejaVu Sans Mono";

    [Fact]
    public async Task 换字体沿用原字号与布局且停止写入即恢复()
    {
        var snapshot = Snapshot(Package("demo.switch", """
            foreach (var c in frame.Clusters)
                if (c.Target.UnitIndex == 1 && frame.TimeUs >= 1500000 && frame.GetTypography(c.Target)?.FontSizePx == 64)
                    output.SetFontFamily(c.Target, "MONO");
            """.Replace("MONO", Mono, StringComparison.Ordinal)));
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var renderer = new SkiaRenderPipeline();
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

    private static EffectPackageContents Package(string id, string evaluate)
    {
        var files = EffectPackageFixture.Files();
        files["src/PackEffect.cs"] = Encoding.UTF8.GetBytes($$"""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed class PackEffect : IPureKaraokeEffect
            {
                public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;
                public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
                {
                    {{evaluate}}
                }
            }
            """);
        var manifest = EffectPackageFixture.Manifest(files);
        manifest["packageId"] = id;
        manifest["sdkVersion"] = "2.10.7";
        manifest["requires"] = new JsonArray("cluster.font", "typography.read");
        var controller = manifest["exports"]![0]!;
        controller["bindingKinds"] = new JsonArray("project");
        controller["outputs"] = new JsonArray(new JsonObject
        {
            ["id"] = "font", ["target"] = "cluster", ["kind"] = "StyleModulation", ["requires"] = new JsonArray("cluster.font"),
            ["dependsOn"] = new JsonArray(),
        });
        return EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files));
    }
}
