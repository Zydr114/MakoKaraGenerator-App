using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Commands;
using MakoKaraGenerator.MkfxCli.Preview;
using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.MkfxCli.Verification;
using MakoKaraGenerator.Runtime.Hosting.Authoring;

namespace MakoKaraGenerator.MkfxCli.Tests;

public sealed class VerificationSelectionTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("mkfx-selection-").FullName;
    public void Dispose() => Directory.Delete(_root, recursive: true);

    private async Task<EffectPackageDefinition> CreatePackage(string template = "material", string? region = null)
    {
        string dir = Path.Combine(_root, "Sample");
        Assert.Equal(0, InitCommand.Run([dir, "--template", template, "--flat", "--quiet"]));
        if (region != null)
        {
            string path = Path.Combine(dir, "manifest.json");
            var manifest = JsonNode.Parse(File.ReadAllText(path))!;
            manifest["exports"]![0]!["regions"] = new JsonArray(region);
            File.WriteAllText(path, manifest.ToJsonString());
        }
        return EffectPackageDefinition.Read(await EffectPackageStorage.ReadSupportedDirectoryAsync(dir));
    }

    [Theory]
    [InlineData(null, 10, "unsungFill")]
    [InlineData("fill", 2, "unsungFill")]
    [InlineData("stroke", 8, "stroke")]
    public async Task WorkshopDefaultAndAllSlotsRespectDeclaredRegions(string? region, int count, string first)
    {
        var definition = await CreatePackage(region: region);
        var sample = Assert.Single(MaterialSlotSelection.Workshop(definition, true, false, []));
        Assert.Equal(first, TemplateMaterialSlots.Name(sample.Slot!.Value));
        var all = MaterialSlotSelection.Workshop(definition, true, true, []);
        Assert.Equal(count, all.Count);
        Assert.Equal(ScriptSampleBuilder.MaterialSlots(sample.Configuration), all.Select(s => s.Slot!.Value));
    }

    [Fact]
    public async Task WorkshopRepeatedOptionsExpandAndDeduplicateWithoutCombiningSlots()
    {
        var definition = await CreatePackage();
        var samples = MaterialSlotSelection.Workshop(definition, false, false, ["fill, sungStroke2", "stroke", "sungFill"]);
        Assert.Equal(["unsungFill", "sungFill", "sungStroke2", "stroke"],
            samples.Select(s => TemplateMaterialSlots.Name(s.Slot!.Value)));
    }

    [Fact]
    public async Task WorkshopRejectsConflictingUnknownEmptyAndUnsupportedSelectors()
    {
        var definition = await CreatePackage(region: "fill");
        Assert.Throws<CliUsageException>(() => MaterialSlotSelection.Workshop(definition, false, true, ["fill"]));
        foreach (string selector in new[] { "stroke", "", "sungFill,", "fill,noSuchSlot", "0" })
            Assert.Throws<CliUsageException>(() => MaterialSlotSelection.Workshop(definition, false, false, [selector]));
    }

    [Fact]
    public async Task WorkshopNonMaterialsRunOncePerExportWithoutPretendingToValidateASlot()
    {
        var definition = await CreatePackage("hybrid");
        Assert.Null(Assert.Single(MaterialSlotSelection.Workshop(definition, false, false, [])).Slot);
        var samples = MaterialSlotSelection.Workshop(definition, true, false, []);
        Assert.Equal(definition.Exports.Length, samples.Count);
        Assert.All(samples, sample => Assert.Null(sample.Slot));
        Assert.Throws<CliUsageException>(() => MaterialSlotSelection.Workshop(definition, true, true, []));
        Assert.Throws<CliUsageException>(() => MaterialSlotSelection.Workshop(definition, true, false, ["sungFill"]));
    }

    [Fact]
    public async Task WorkshopFlagsRequireWorkshop()
    {
        await CreatePackage();
        foreach (string option in new[] { "--all-exports", "--all-material-slots", "--material-slot=stroke" })
            await Assert.ThrowsAsync<CliUsageException>(() =>
                VerifyCommand.RunAsync([Path.Combine(_root, "Sample"), option], CancellationToken.None));
    }

    private VerifyConfig LoadVariant(EffectPackageDefinition definition, string variant)
    {
        string path = Path.Combine(_root, "verify.json");
        File.WriteAllText(path, """{"fixture":{"background":"solid"},"variants":[""" + variant + "]}");
        return VerifyConfigLoader.LoadFromFile(path, definition);
    }

    [Fact]
    public async Task PreviewSwapsBothOutlinesBeforeApplyingSelectedPackageMaterials()
    {
        var definition = await CreatePackage();
        var config = LoadVariant(definition, """{"materialSlots":["sungFill","stroke2","sungStroke4"]}""");
        var variant = Assert.Single(config.Variants);
        var baseline = FixtureFactory.CreateBaselineProject(config, variant);
        var preview = PreviewLyricStyle.Apply(baseline);
        var style = preview.LyricStyle;
        Assert.True(style.IsValid);
        Assert.Equal(700, style.FontWeight);
        Assert.Equal(DevKitFont.Japanese, style.FontFamilyName);
        Assert.Empty(style.FallbackFamilyNames);
        var white = Assert.IsType<MaterialSpec.Solid>(style.Unsung.Fill.Material);
        var pink = Assert.IsType<MaterialSpec.Gradient>(style.Sung.Fill.Material);
        Assert.Equal(RgbaColor.White, white.Color);
        Assert.Equal(GradientKind.Linear, pink.Value.Kind);
        Assert.Equal(GradientCoordinateSpace.Glyph, pink.Value.CoordinateSpace);
        Assert.Equal(90, pink.Value.AngleDegrees);
        Assert.NotEqual(pink.Value.Stops[0].Color, pink.Value.Stops[^1].Color);
        Assert.Equal(pink, style.Unsung.Strokes[0].Material);
        Assert.Equal(white, style.Unsung.Strokes[1].Material);
        Assert.Equal(white, style.ResolveSung().Strokes[0].Material);
        Assert.Equal(pink, style.ResolveSung().Strokes[1].Material);
        Assert.Null(style.Unsung.Glow);
        Assert.Null(style.ResolveSung().Glow);

        var mounted = FixtureFactory.ApplyVariant(preview, definition.Contents, variant).LyricStyle;
        Assert.IsType<MaterialSpec.PackageMaterial>(mounted.Sung.Fill.Material);
        Assert.IsType<MaterialSpec.PackageMaterial>(mounted.Unsung.Strokes[1].Material);
        Assert.IsType<MaterialSpec.PackageMaterial>(mounted.ResolveSung().Strokes[3].Material);
        Assert.Equal(white, mounted.Unsung.Fill.Material);
        Assert.Equal(pink, mounted.Unsung.Strokes[0].Material);
        Assert.Equal(700, baseline.LyricStyle.FontWeight);
        Assert.Equal(style.FontFamilyName, baseline.LyricStyle.FontFamilyName);
        Assert.Equal(new RgbaColor(242, 244, 248), baseline.LyricStyle.UnsungFill.Color);
        Assert.Equal(new RgbaColor(255, 120, 170), baseline.LyricStyle.SungFill.Color);
        Assert.Null(baseline.LyricStyle.UnsungFill.Gradient);
    }

    [Theory]
    [InlineData("{}", "unsungFill,sungFill,unsungStroke,sungStroke")]
    [InlineData("""{"materialSlots":["fill","stroke"]}""", "unsungFill,sungFill,unsungStroke,sungStroke")]
    [InlineData("""{"materialSlots":["UnsungStroke"]}""", "unsungStroke")]
    [InlineData("""{"materialSlots":["sungFill","sungStroke"]}""", "sungFill,sungStroke")]
    [InlineData("""{"materialSlots":["stroke2","sungStroke3","stroke4"]}""", "stroke2,sungStroke3,stroke4")]
    [InlineData("""{"materialSlots":["sungStroke4"]}""", "sungStroke4")]
    public async Task ScenarioUsesOnlyRequestedMaterialLayersAndMatchesBaselineGeometry(string variant, string expected)
    {
        var definition = await CreatePackage();
        var config = LoadVariant(definition, variant);
        var v = Assert.Single(config.Variants);
        Assert.Equal(expected.Split(','), v.MaterialSlots.Select(MaterialSlotSelection.ScenarioName));
        var baseline = FixtureFactory.CreateBaselineProject(config, v);
        var project = FixtureFactory.ApplyVariant(baseline, definition.Contents, v);
        foreach (bool sung in new[] { false, true })
        {
            var style = project.LyricStyle.Appearance(sung);
            var reference = baseline.LyricStyle.Appearance(sung);
            Assert.Equal(v.MaterialSlots.Contains(sung ? TemplateMaterialSlot.SungFill : TemplateMaterialSlot.UnsungFill),
                style.Fill.Material is MaterialSpec.PackageMaterial);
            int count = v.MaterialSlots.Where(s => TemplateMaterialSlots.IsStroke(s) && TemplateMaterialSlots.IsSung(s) == sung)
                .Select(TemplateMaterialSlots.StrokeIndex).DefaultIfEmpty(0).Max() + 1;
            Assert.Equal(count, style.Strokes.Count);
            Assert.Equal(style.Strokes.Select(layer => layer.WidthPx), reference.Strokes.Select(layer => layer.WidthPx));
            for (int i = 0; i < count; i++)
            {
                Assert.IsNotType<MaterialSpec.PackageMaterial>(reference.Strokes[i].Material);
                Assert.Equal(v.MaterialSlots.Contains(TemplateMaterialSlots.ForStroke(sung, i)),
                    style.Strokes[i].Material is MaterialSpec.PackageMaterial);
            }
        }
    }

    [Fact]
    public async Task ScenarioRejectsUnknownSlotsAndMismatchedRegionsEvenWhenAnotherSlotIsValid()
    {
        var definition = await CreatePackage(region: "fill");
        foreach (string slots in new[] { "[]", "null", "false", "[null]", "[5]", "\"fill\"",
                     """["sungFill","stroke"]""", """["fill","sungStrke"]""", """["sungStroke5"]""" })
            Assert.Contains("materialSlots", Assert.Throws<CliUsageException>(() =>
                LoadVariant(definition, """{"materialSlots":""" + slots + "}")).Message);
        Assert.Throws<CliUsageException>(() => LoadVariant(definition, """{"mount":"instance"}"""));
    }

    [Fact]
    public async Task ScenarioRejectsSlotsOnNonMaterialExports()
    {
        var definition = await CreatePackage("controller");
        Assert.Throws<CliUsageException>(() => LoadVariant(definition, """{"materialSlots":["fill"]}"""));
    }

    [Theory]
    [InlineData("""{"binding":"lines"}""", "project")]
    [InlineData("""{"binding":"lines","subscription":"boundSources"}""", "boundSources")]
    [InlineData("""{"binding":"lines","subscription":"branch"}""", "branch")]
    [InlineData("""{"binding":"lines","subscription":"project"}""", "project")]
    public async Task InstanceSubscriptionIsIndependentOfWriteBinding(string variant, string expected)
    {
        var definition = await CreatePackage("controller");
        var config = LoadVariant(definition, variant);
        var v = Assert.Single(config.Variants);
        var baseline = FixtureFactory.CreateBaselineProject(config, v);
        var project = FixtureFactory.ApplyVariant(baseline, definition.Contents, v);
        var instance = Assert.Single(project.Effects.Instances);
        var branch = baseline.Lyrics.Branches[0];
        Assert.Equal(ProjectEffectBindingKind.Lines, instance.Binding.Kind);
        Assert.Equal(branch.Lines[0].Id, Assert.Single(instance.Binding.Ids));
        Assert.Equal(expected, instance.Subscription.Kind);
        Assert.Equal(expected == "branch" ? branch.Id : null, instance.Subscription.BranchId);
    }

    [Theory]
    [InlineData("controller", """{"binding":"ary"}""")]
    [InlineData("controller", """{"subscription":"boundSource"}""")]
    [InlineData("controller", """{"subscription":null}""")]
    [InlineData("material", """{"subscription":"project"}""")]
    [InlineData("material", """{"binding":"lines"}""")]
    public async Task InvalidBindingOrSubscriptionIsRejectedBeforeRendering(string template, string variant)
    {
        var definition = await CreatePackage(template);
        Assert.Throws<CliUsageException>(() => LoadVariant(definition, variant));
    }
}
