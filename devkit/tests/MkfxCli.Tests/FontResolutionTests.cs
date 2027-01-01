using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.MkfxCli.Verification;
using MakoKaraGenerator.Rendering.Skia;

namespace MakoKaraGenerator.MkfxCli.Tests;

public sealed class FontResolutionTests
{
    [Fact]
    public void OnlyOneFontFileWithOneRealWeightIsEmbedded()
    {
        var resources = typeof(DevKitFont).Assembly.GetManifestResourceNames();
        Assert.Contains("MkfxCli.Assets.ResourceHanRounded-OFL.txt", resources);
        var fonts = resources.Where(n => n.EndsWith(".ttc.br") || n.EndsWith(".ttf.br") || n.EndsWith(".otf.br"));
        Assert.Equal("MkfxCli.Assets.ResourceHanRounded-Bold.ttc.br", Assert.Single(fonts));
        Assert.Equal(5, DevKitFont.Families.Count);
        foreach (string name in DevKitFont.Families)
        {
            Assert.StartsWith("Resource Han Rounded ", name);
            using var face = DevKitFont.OpenFace(name);
            Assert.Equal(name, face.FamilyName);
            Assert.Equal(700, face.FontWeight);
            Assert.True(SkiaTypefaceCoverage.IsElementCoveredBy(face, "□车窗上的雨滴夜空さくらchén guāng"));
        }
    }

    [Fact]
    public void SheetsAndDebugLabelsUseTheEmbeddedChineseFace()
    {
        using var face = ContactSheetRenderer.LoadLabelTypeface();
        Assert.Equal("Resource Han Rounded SC", face.FamilyName);
        Assert.Equal(700, face.FontWeight);
    }

    [Theory]
    [InlineData(null, null, null)]
    [InlineData("embedded", "EMBEDDED", null)]
    [InlineData("missing/font.ttc", null, "--font")]
    [InlineData(null, "Some System Family", "fixture.font")]
    [InlineData("embedded", "./missing.ttf", "fixture.font")]
    [InlineData("Old Family", "font.otf", "--font 和 fixture.font")]
    public void LegacyOptionsNeverSelectAnExternalFont(string? cli, string? fixture, string? ignored)
    {
        var source = DevKitFont.ReportOptions(cli, fixture, new(false, true, false));
        Assert.Equal("embedded", source.Kind);
        if (ignored is null) Assert.Null(source.Warning);
        else Assert.Contains("已忽略 " + ignored, source.Warning);
    }

    [Fact]
    public void BackgroundStillPrefersWorkingDirectoryWithScenarioFallback()
    {
        string scenario = Directory.CreateTempSubdirectory("mkfx-background-").FullName;
        string name = Guid.NewGuid().ToString("N") + ".png";
        string local = Path.Combine(scenario, name);
        string file = Path.GetFullPath(name);
        try
        {
            File.WriteAllBytes(local, []);
            Assert.Equal(local, EmbeddedResources.ResolveBackgroundOption(name, scenario, new(false, true, false)));
            File.WriteAllBytes(file, []);
            Assert.Equal(file, EmbeddedResources.ResolveBackgroundOption(name, scenario, new(false, true, false)));
        }
        finally
        {
            File.Delete(file);
            Directory.Delete(scenario, recursive: true);
        }
    }
}
