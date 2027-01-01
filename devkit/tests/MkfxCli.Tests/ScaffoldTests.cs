using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.MkfxCli.Commands;
using MakoKaraGenerator.MkfxCli.Runtime;

namespace MakoKaraGenerator.MkfxCli.Tests;

public sealed class ScaffoldTests
{
    [Theory]
    [InlineData("controller")]
    [InlineData("visual")]
    [InlineData("graph")]
    [InlineData("material")]
    [InlineData("hybrid")]
    public async Task InMemoryPackageMatchesCliDirectoryIncludingSourceAndManifestDigests(string template)
    {
        const string id = "demo.parity", name = "LyricGlow", title = "樱花 \"光\" \\夜";
        var expected = EffectPackageScaffold.Create(template, name, id, title);
        Assert.Equal(id, expected.PackageId);
        Assert.Equal(title, expected.Name);
        string[] exports = template == "hybrid" ? ["lyric-glow", "token-blur"] : ["lyric-glow"];
        Assert.Equal(exports, EffectPackageDefinition.Read(expected).Exports.Select(export => export.Id));

        var temp = Directory.CreateTempSubdirectory("mkfx-scaffold-");
        try
        {
            string directory = Path.Combine(temp.FullName, name);
            Assert.Equal(0, InitCommand.Run([directory, "--template", template, "--id", id, "--name", title, "--quiet"]));
            Assert.True(File.Exists(Path.Combine(directory, "verify.json")));
            string package = Path.Combine(directory, "package");
            Assert.False(ManifestHelper.Refresh(package, writeChanges: false).ManifestChanged);
            var loaded = await EffectPackageTransfer.ReadSupportedDirectoryAsync(package);
            Assert.Equal(expected.Revision, loaded.Revision);
            Assert.DoesNotContain(loaded.Files, file => file.Path == "verify.json");
        }
        finally { temp.Delete(true); }
    }

    [Fact]
    public void NonAsciiNameHasStableFallbackIdsAndCannotChangeManifestStructure()
    {
        const string displayName = "白夜\n\"version\": \"42\"";
        var package = EffectPackageScaffold.Create("visual", "白夜", displayName: displayName);
        Assert.Equal("author.custom-effect", package.PackageId);
        Assert.Equal("1.0.0", package.Version);
        Assert.Equal(displayName, package.Name);
        Assert.Equal("custom-effect", Assert.Single(EffectPackageDefinition.Read(package).Exports).Id);
        Assert.Contains(package.Files, file => file.Path == "src/CustomEffect.cs");
    }

    [Fact]
    public void InvalidTemplateOrEmptyNameIsRejected()
    {
        Assert.Throws<ArgumentException>(() => EffectPackageScaffold.Create("other", "Sample"));
        Assert.Throws<ArgumentException>(() => EffectPackageScaffold.Create("controller", " "));
    }
}
