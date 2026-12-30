using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.TestSupport;
using MakoKaraGenerator.Text;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class FontHandleTests
{
    private const string Normal = "fonts/normal.ttf";
    private const string Heavy = "fonts/heavy.ttf";
    private static string Family => OperatingSystem.IsWindows() ? "Arial" : "DejaVu Sans";

    private static byte[] Font(SKFontStyle style)
    {
        using var typeface = SKTypeface.FromFamilyName(Family, style);
        using var stream = typeface.OpenStream();
        byte[] data = new byte[stream.Length];
        Assert.Equal(data.Length, stream.Read(data, data.Length));
        return data;
    }

    private static EffectPackageContents Package(string packageId, bool handles = true)
    {
        var files = EffectPackageFixture.Files();
        files[Normal] = Font(SKFontStyle.Normal);
        files[Heavy] = Font(SKFontStyle.Bold);
        files["src/PackEffect.cs"] = Encoding.UTF8.GetBytes("""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record Faces(FontHandle Normal) : PreparedEffect;
            public sealed class PackEffect : IPureKaraokeEffect<Faces>, ITokenTypographyEffect
            {
                public void ConfigureTypography(TypographyContext source, TypographyOutput output)
                {
                    output.SetFont(source.Tokens[0].Id, source.GetFont("fonts/heavy.ttf"), 64);
                }
                public Faces Declare(DeclareContext source) => new Faces(source.Resources.GetFont("fonts/normal.ttf"));
                public void Evaluate(in TextFrame frame, Faces data, TextOutput output)
                {
                    if (frame.TimeUs >= 1500000)
                        foreach (var item in frame.Clusters)
                            if (item.Target.RubyId == null) output.SetFont(item.Target, data.Normal);
                }
            }
            """);
        var manifest = EffectPackageFixture.Manifest(files);
        foreach (var file in manifest["files"]!.AsArray())
            if (file!["path"]!.GetValue<string>() is Normal or Heavy) file["role"] = "font";
        manifest["packageId"] = packageId;
        manifest["requires"] = new JsonArray("token.typography", "cluster.font");
        if (handles) manifest["requires"]!.AsArray().Add("resources.fontHandle");
        var export = manifest["exports"]![0]!;
        export["bindingKinds"] = new JsonArray("project");
        export["outputs"] = new JsonArray(Output("set", "baseToken", "token.typography"), Output("face", "cluster", "cluster.font"));
        return EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files));

        static JsonObject Output(string id, string target, string capability) => new()
        {
            ["id"] = id, ["kind"] = "StyleModulation", ["target"] = target,
            ["requires"] = new JsonArray(capability), ["dependsOn"] = new JsonArray(),
        };
    }

    [Fact]
    public void 固定字体限制路径索引包修订和能力且普通族名不能冒充句柄()
    {
        static ResourceCatalog Catalog(string id, bool handles = true)
            => EffectPackageResourceCatalog.Create(EffectPackageDefinition.Read(Package(id, handles)));
        var catalog = Catalog("demo.font");
        var font = catalog.GetFont(Heavy);
        Assert.Equal(0, font.FaceIndex);
        Assert.Equal("demo.font", font.Identity.PackageId);
        Assert.Throws<ArgumentOutOfRangeException>(() => catalog.GetFont(Heavy, 1));
        Assert.Throws<KeyNotFoundException>(() => catalog.GetFont("README.md"));
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => Catalog("demo.none", false).GetFont(Heavy)).Code);
        Assert.Equal("InvalidFontResource", Assert.Throws<EffectOutputException>(() => Catalog("demo.other").ResolveFont(font)).Code);
        Assert.Equal("InvalidFontFamily", Assert.Throws<EffectOutputException>(() => TypographyOutput.ValidateFamily(font.Key)).Code);
    }

    [Fact]
    public async Task 同一字体族不同字面在实际包静态和动态写入中分别命中()
    {
        var package = Package("demo.font");
        var snapshot = BaseMaterialPackageFixture.Snapshot(package, [BaseMaterialPackageFixture.Instance(package) with
        {
            ExportId = "scale", Parameters = EffectParameterOverrides.Parse("{}"),
        }]);
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        var fonts = package.Files.Where(file => file.Role == "font").Select(file => file.Content.AsMemory()).ToArray();
        var factory = compiled.CreateFactory(() => new SkiaSceneGeometry(new SkiaTextLayoutEngine(fonts), true, null, null));
        await using var source = await factory.CreateAsync(snapshot);
        var original = await BaseMaterialPackageFixture.Prepare(source, snapshot, 1_000_000);
        var changed = await BaseMaterialPackageFixture.Prepare(source, snapshot, 2_000_000);
        var again = await BaseMaterialPackageFixture.Prepare(source, snapshot, 1_000_000);
        Assert.Empty(original.ClusterFonts);
        Assert.Equal(2, changed.ClusterFonts.Count);
        Assert.Empty(again.ClusterFonts);
        var sample = original.FinalGeometry[0].Clusters.First(c => c.Target.RubyId is null);
        Assert.Equal(Family, sample.Typography!.FontFamilyName);
        var key = changed.ClusterFonts[sample.Target];
        var resources = compiled.Packages.Single().Resources;
        Assert.Equal(resources.GetFont(Normal).Key, key);
        using var engine = new SkiaTextLayoutEngine(fonts);
        using var renderer = new SkiaRenderPipeline(engine);
        var old = V2GroupGraphPackageFixture.Pixels(snapshot, original, renderer);
        Assert.NotEqual(old, V2GroupGraphPackageFixture.Pixels(snapshot, changed, renderer));
        Assert.Equal(old, V2GroupGraphPackageFixture.Pixels(snapshot, again, renderer));
        var options = new TextLayoutOptions { FamilyName = resources.GetFont(Heavy).Key, FontSizePx = 64 };
        var heavy = engine.Shape("A", options);
        var normal = engine.Shape("A", options with { FamilyName = key });
        Assert.Equal(heavy.DrawUnits[0].FamilyName, normal.DrawUnits[0].FamilyName);
        Assert.NotEqual(normal.InkBounds, heavy.InkBounds);
        Assert.Equal(heavy.InkBounds!.Value.Right - heavy.InkBounds!.Value.Left, sample.Geometry.InkBounds!.Value.Width, .001d);
        Assert.Equal(normal.InkBounds!.Value.Right - normal.InkBounds!.Value.Left, sample.FontInkSource!(sample.Target.UnitIndex, key)!.Value.Width, .001d);
    }
}
