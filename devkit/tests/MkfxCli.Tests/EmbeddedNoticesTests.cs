using MakoKaraGenerator.MkfxCli.Runtime;

namespace MakoKaraGenerator.MkfxCli.Tests;

public sealed class EmbeddedNoticesTests
{
    [Theory]
    [InlineData("MkfxCli.LICENSE")]
    [InlineData("MkfxCli.Assets.ResourceHanRounded-OFL.txt")]
    [InlineData("MkfxCli.Notices.SvgSkia.ExCSS-MIT.txt")]
    [InlineData("MkfxCli.Notices.SvgSkia.Svg.Skia-MIT.txt")]
    [InlineData("MkfxCli.Notices.SvgSkia.Svg.Custom-MS-PL.txt")]
    [InlineData("MkfxCli.Notices.SvgSkia.README.md")]
    public void SingleExecutableRetainsNotices(string name)
    {
        using var stream = typeof(EmbeddedResources).Assembly.GetManifestResourceStream(name);
        Assert.NotNull(stream);
        Assert.True(stream.Length > 0);
    }
}
