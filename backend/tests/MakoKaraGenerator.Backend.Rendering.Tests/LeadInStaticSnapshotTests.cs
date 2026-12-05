using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Rendering.Tests;

public sealed class LeadInStaticSnapshotTests
{
    [Fact]
    public void 前奏配置与内联样式在静态Worker源中完整无损往返()
    {
        ProjectSnapshot source = StaticSnapshotFixture.Create();
        ProjectSnapshot decoded = StaticProjectSnapshotCodec.Decode(StaticProjectSnapshotCodec.Encode(source));
        foreach (var program in source.LyricPresentation.Programs)
        {
            var copy = decoded.LyricPresentation.Programs.Single(p => p.Id == program.Id);
            Assert.Equal(program.LeadInStyle, copy.LeadInStyle);
            Assert.Equal(program.LeadIns.ToArray(), copy.LeadIns.ToArray());
            Assert.Equal(program.LeadInGeneration, copy.LeadInGeneration);
        }
        Assert.NotEmpty(source.LyricPresentation.Programs.SelectMany(p => p.LeadIns));
    }
}
