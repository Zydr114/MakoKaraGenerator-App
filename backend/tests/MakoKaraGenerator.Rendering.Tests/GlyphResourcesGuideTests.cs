using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.TestSupport;
using MakoKaraGenerator.Text;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class GlyphResourcesGuideTests
{
    [Fact]
    public async Task 字形资源指南可加载并在同一词元中分别命中字形集和精确字体()
    {
        string document = File.ReadAllText(Guide()).ReplaceLineEndings("\n");
        byte[] Block(string language, int index = 1) => Encoding.UTF8.GetBytes(
            document.Split("```" + language + "\n", StringSplitOptions.None)[index].Split("```", StringSplitOptions.None)[0]);
        var manifest = JsonNode.Parse(Block("json", 2))!;
        using var bitmap = new SKBitmap(512, 256);
        bitmap.Erase(SKColors.Transparent);
        using (var canvas = new SKCanvas(bitmap))
        using (var paint = new SKPaint { Color = SKColors.White })
            canvas.DrawRect(14, 14, 100, 100, paint);
        using var image = SKImage.FromBitmap(bitmap);
        using var data = image.Encode(SKEncodedImageFormat.Png, 100);
        var files = new Dictionary<string, byte[]>
        {
            ["src/TeaType.cs"] = Block("csharp"), ["art/tea.json"] = Block("json"),
            ["fonts/normal.ttf"] = Font(SKFontStyle.Normal), ["fonts/heavy.ttf"] = Font(SKFontStyle.Bold),
            ["art/body.png"] = data.ToArray(), ["art/shell.png"] = data.ToArray(), ["art/shine.png"] = data.ToArray(),
        };
        foreach (var file in manifest["files"]!.AsArray())
            file!["sha256"] = Convert.ToHexStringLower(SHA256.HashData(files[file["path"]!.GetValue<string>()]));
        var package = EffectPackageContents.CreateSupported(Encoding.UTF8.GetBytes(manifest.ToJsonString()), EffectPackageFixture.Inputs(files));
        var snapshot = BaseMaterialPackageFixture.Snapshot(package, [BaseMaterialPackageFixture.Instance(package) with
        {
            ExportId = "teaType", Parameters = EffectParameterOverrides.Parse("{}"),
        }]);
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        Assert.Empty(compiled.Packages.Single().Artifact.Diagnostics);
        var fonts = package.Files.Where(file => file.Role == "font").Select(file => file.Content.AsMemory()).ToArray();
        var factory = compiled.CreateFactory(() => new SkiaSceneGeometry(new SkiaTextLayoutEngine(fonts), true, null, null));
        await using var source = await factory.CreateAsync(snapshot);
        var frame = await BaseMaterialPackageFixture.Prepare(source, snapshot);
        var glyph = Assert.Single(frame.GlyphFaces);
        var font = Assert.Single(frame.ClusterFonts);
        Assert.NotEqual(glyph.Key, font.Key);
        var resources = compiled.Packages.Single().Resources;
        Assert.Equal(resources.GetFont("fonts/heavy.ttf").Key, font.Value);
        Assert.Equal(resources.GetImage("art/body.png"), glyph.Value.Body.Image);
        Assert.Equal(2, glyph.Value.Layers.Length);
        Assert.Equal(SweepRegion.Sung, glyph.Value.Layers[1].Coverage);
        var ended = await BaseMaterialPackageFixture.Prepare(source, snapshot, 3_000_000);
        Assert.Empty(ended.GlyphFaces);
        Assert.Empty(ended.ClusterFonts);
    }

    private static byte[] Font(SKFontStyle style)
    {
        using var typeface = SKTypeface.FromFamilyName(OperatingSystem.IsWindows() ? "Arial" : "DejaVu Sans", style);
        using var stream = typeface.OpenStream();
        byte[] data = new byte[stream.Length];
        Assert.Equal(data.Length, stream.Read(data, data.Length));
        return data;
    }

    private static string Guide([CallerFilePath] string file = "") =>
        Path.Combine(Path.GetDirectoryName(file)!, "../../../docs/style-reference/guide-glyph-resources.md");
}
