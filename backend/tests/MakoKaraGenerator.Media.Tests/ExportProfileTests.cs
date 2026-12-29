namespace MakoKaraGenerator.Media.Tests;

public sealed class ExportProfileTests
{
    [Fact]
    public void 预设在产物读写与报告校验间一致()
    {
        Assert.Equal(ExportProfile.All.Length, ExportProfile.All.Select(p => p.Id).Distinct().Count());
        foreach (var profile in ExportProfile.All)
        {
            Assert.Same(profile, ExportProfile.Get(profile.Id));
            Assert.Equal(profile.Extension, ExportProfile.ExtensionForContentType(profile.ContentType));
            Assert.Equal(profile.ContentType, ExportProfile.ContentTypeForFile("media" + profile.Extension));
            Assert.Equal(profile.HasAlpha, MediaStreamInfo.HasAlphaPixelFormat(profile.PixelFormat));
            Assert.True(profile.MatchesPixelFormat(profile.PixelFormat));
            Assert.True(profile.SupportsDimensions(1920, 1080));
            Assert.Equal(!profile.RequiresEvenDimensions, profile.SupportsDimensions(321, 179));
        }
        Assert.Throws<ArgumentException>(() => ExportProfile.Get("mov"));
        Assert.Throws<ArgumentException>(() => ExportProfile.ContentTypeForFile("media.avi"));
        Assert.Throws<ArgumentException>(() => ExportProfile.ExtensionForContentType("video/unknown"));
    }
}
