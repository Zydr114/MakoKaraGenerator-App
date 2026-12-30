using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.TestSupport;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class GlyphSetResourceTests
{
    private const string Descriptor = """
        {"id":"tea","unitsPerEm":100,"atlas":{"rows":2,"columns":4,"padding":14},
        "layers":{"body":"sheet.png","shell":"paper.png"},
        "glyphs":{"ゆ":{"cell":0},"ffi":{"cell":2},"が":{"cell":7,"baseline":90,"offsetX":2,"offsetY":3,"scale":0.8}}}
        """;
    private const string Capability = "resources.glyphSet";

    private static EffectPackageContents Contents(string descriptor = Descriptor, bool enabled = true)
    {
        var files = EffectPackageFixture.Files();
        files["src/PackEffect.cs"] = Encoding.UTF8.GetBytes("""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record Art(GlyphSet Set, GlyphSetEntry Entry, GlyphSetLayer Ink) : PreparedEffect;
            public sealed class PackEffect : IPureKaraokeEffect<Art>
            {
                public Art Declare(DeclareContext source)
                {
                    var set = source.Resources.GetGlyphSet("tea");
                    var entry = set.GetGlyph("ゆ");
                    return new Art(set, entry, entry.GetLayer("body"));
                }

                public void Evaluate(in TextFrame frame, Art data, TextOutput output)
                {
                    if (data.Set.TryGetGlyph("ffi", out var cell) && cell.TryGetLayer("shell", out var layer))
                        _ = new Sprite(layer.Image, Affine2.Identity, ColorRgba.White, layer.Source);
                }
            }
            """);
        files["set.json"] = Encoding.UTF8.GetBytes(descriptor);
        using var bitmap = new SKBitmap(8, 4);
        bitmap.Erase(SKColors.White);
        using var image = SKImage.FromBitmap(bitmap);
        using var data = image.Encode(SKEncodedImageFormat.Png, 100);
        files["sheet.png"] = data.ToArray();
        files["paper.png"] = data.ToArray();
        var manifest = EffectPackageFixture.Manifest(files);
        if (enabled) manifest["requires"]!.AsArray().Add(Capability);
        foreach (var file in manifest["files"]!.AsArray())
        {
            if (file!["path"]!.GetValue<string>() == "set.json") file["role"] = "glyphSet";
            if (file["path"]!.GetValue<string>() is "sheet.png" or "paper.png") file["role"] = "image";
        }
        return EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files));
    }

    private static Task<CompiledEffectPackage> Compile(EffectPackageContents package) => CompiledEffectPackage.CompileAsync(
        EffectPackageDefinition.Read(package), new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0")),
        new PackageImageValidator());

    [Fact]
    public async Task 真实纯脚本可保存字形集且按完整文本匹配各层相同的归一化单元()
    {
        var package = Contents();
        var compiled = await Compile(package);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Artifact.Diagnostics));
        var set = compiled.Resources.GetGlyphSet("tea");
        Assert.Equal(package.Revision, set.Identity.Revision);
        Assert.Equal(3, set.Count);
        Assert.Equal(["ゆ", "ffi", "が"], set.Entries.Select(x => x.Text));
        Assert.All(set.Entries, entry => Assert.Same(entry, set.GetGlyph(entry.Text)));
        Assert.False(set.TryGetGlyph("が", out _));
        Assert.True(set.TryGetGlyph("が", out var glyph));
        Assert.Equal(90, glyph.Baseline);
        Assert.Equal(.8, glyph.Scale);
        Assert.Equal(2, glyph.OffsetX);
        Assert.Equal(3, glyph.OffsetY);
        Assert.Equal(14, glyph.Padding);
        Assert.Equal(100, glyph.UnitsPerEm);
        Assert.Equal(88, set.GetGlyph("ゆ").Baseline);
        Assert.False(glyph.TryGetLayer("missing", out _));
        Assert.Throws<KeyNotFoundException>(() => glyph.GetLayer("missing"));
        var body = glyph.GetLayer("body");
        var shell = glyph.GetLayer("shell");
        Assert.Equal(new Rect2(.75, .5, 1, 1), body.Source);
        Assert.Equal(body.Source, shell.Source);
        var shape = GlyphShape.FromGlyphSet(glyph, "body", GlyphColorMode.Multiply);
        Assert.Equal(body.Source, shape.Source);
        Assert.Equal(new Rect2(-14, -14, 114, 114), shape.DesignBounds);
        Assert.Equal(90, shape.Baseline);
        Assert.Equal(.8, shape.Scale);
        Assert.Equal(glyph.OffsetX, shape.OffsetX);
        Assert.Equal(glyph.OffsetY, shape.OffsetY);
        Assert.Equal(compiled.Resources.GetImage("sheet.png"), body.Image);
        Assert.Equal(compiled.Resources.GetImage("paper.png"), shell.Image);
        Assert.Equal(new Rect2(.5, 0, .75, .5), set.GetGlyph("ffi").Source);
    }

    [Fact]
    public void 旧包无显式授权时同名角色保持原字节并拒绝访问()
    {
        var package = Contents("legacy-non-json", enabled: false);
        Assert.Empty(package.GlyphSets);
        var catalog = EffectPackageResourceCatalog.Create(EffectPackageDefinition.Read(package));
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => catalog.GetGlyphSet("tea")).Code);
    }

    [Theory]
    [InlineData("sheet.png", "README.md", "PackageGlyphSetImageMissing")]
    [InlineData("sheet.png", "new.png", "PackageGlyphSetImageMissing")]
    [InlineData("\"cell\":7", "\"cell\":8", "PackageParameterOutOfRange")]
    [InlineData("\"cell\":7", "\"cell\":3.2", "PackageParameterTypeMismatch")]
    [InlineData("\"columns\":4", "\"columns\":0", "PackageParameterOutOfRange")]
    [InlineData("\"scale\":0.8", "\"scale\":0", "PackageParameterOutOfRange")]
    [InlineData("\"scale\":0.8", "\"scale\":0.0009", "PackageParameterOutOfRange")]
    [InlineData("\"scale\":0.8", "\"scale\":16.01", "PackageParameterOutOfRange")]
    [InlineData("\"padding\":14", "\"padding\":-1", "PackageParameterOutOfRange")]
    [InlineData("\"scale\":0.8", "\"size\":1", "PackageSemanticUnknownField")]
    [InlineData("\"ffi\":", "\"ゆ\":", "PackageJsonDuplicateKey")]
    [InlineData("\"shell\":", "\"body\":", "PackageJsonDuplicateKey")]
    public void 清单接纳前拒绝无效描述和错误引用(string old, string replacement, string code)
    {
        var error = Assert.Throws<EffectPackageException>(() => Contents(Descriptor.Replace(old, replacement, StringComparison.Ordinal)));
        Assert.Equal(code, error.Code);
        Assert.StartsWith("set.json", error.Path, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("0.001", .001)]
    [InlineData("16", 16)]
    public void 预检接受的字形集缩放边界可以直接生成字形(string number, double expected)
    {
        var package = Contents(Descriptor.Replace("0.8", number, StringComparison.Ordinal));
        var catalog = EffectPackageResourceCatalog.Create(EffectPackageDefinition.Read(package));
        var glyph = catalog.GetGlyphSet("tea").GetGlyph("が");
        Assert.Equal(expected, GlyphShape.FromGlyphSet(glyph).Scale);
    }

    [Fact]
    public async Task 预检和渲染都拒绝非整像素的图集单元()
    {
        var package = Contents(Descriptor.Replace("\"columns\":4", "\"columns\":5", StringComparison.Ordinal));
        Assert.Equal("PackageGlyphSetGridInvalid", (await Assert.ThrowsAsync<EffectPackageException>(() => Compile(package))).Code);
        Assert.Equal("PackageGlyphSetGridInvalid", Assert.Throws<EffectPackageException>(() => PackageGraphImages.Load(package)).Code);
    }
}
