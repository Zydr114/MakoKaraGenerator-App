using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using F = MakoKaraGenerator.Rendering.Tests.V2GroupGraphPackageFixture;
using T = MakoKaraGenerator.Rendering.Tests.TextPresentationTests;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class CaptionKaraokeTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 单行及双行预显替换与字幕退场共存时演唱进度和路径不变(bool slots)
    {
        static LyricLine Line(string id, long start) =>
            LyricLine.Create(id, "AB", new(start, start + 800_000), TimingStatus.Edited,
                [LyricToken.Create(id + "a", "A", new(start, start + 400_000), TimingStatus.Edited),
                 LyricToken.Create(id + "b", "B", new(start + 400_000, start + 800_000), TimingStatus.Edited)]);
        var original = T.CaptionProject(LyricsDocument.Create([Line("a", 0), Line("b", 800_000), Line("c", 1_600_000)]));
        if (slots) original = PresentationEditor.SetBranch(original, new()
        {
            BranchId = "primary",
            SlotSequenceProfile = SlotSequenceAnimationProfile.Default with { RetentionPolicy = SlotRetentionPolicy.UntilSlotReplacement },
        });
        var reference = ProjectSnapshot.FromProject(original with { LyricPresentation = original.LyricPresentation with
            { Nodes = [.. original.LyricPresentation.Nodes.Where(node => node.TextBlock is null)] } });
        var snapshot = ProjectSnapshot.FromProject(T.Attach(original, await T.ClusterExit(), "cluster-exit"));
        var compiled = await F.Compile(snapshot);
        await using var session = await F.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var renderer = new SkiaRenderPipeline();
        foreach (long time in new long[] { 100_000, 200_000, 399_999, 400_000, 799_999, 800_000,
                     999_999, 1_000_000, 1_199_999, 1_200_000, 1_350_000, 1_600_000, 2_000_000, 1_100_000 })
        {
            var expected = renderer.GetSceneFrame(reference, time);
            var prepared = await F.Prepare(session, snapshot, time);
            var scene = prepared.Scene;
            var lyrics = scene.Lines.Where(row => row.Content.Lyric is not null).ToArray();
            Assert.Equal(expected.Lines.Length, lyrics.Length);
            Assert.Equal(slots && time >= 400_000 ? 2 : 1, lyrics.Length);
            for (int i = 0; i < lyrics.Length; i++)
            {
                var baseline = expected.Lines[i];
                var actual = lyrics[i];
                Assert.Null(actual.ExitReplica);
                Assert.Equal(baseline.ParentId, actual.ParentId);
                Assert.Equal(baseline.Frame.Line!.Id, actual.Frame.Line!.Id);
                Assert.Equal(baseline.Frame.LineProgress, actual.Frame.LineProgress);
                Assert.Equal(baseline.Frame.Tokens.ToArray(), actual.Frame.Tokens.ToArray());
            }
            foreach (var token in expected.TokenGeometries)
            {
                var actual = Assert.Single(prepared.FinalGeometry, g => g.WithRuby.TokenId == token.WithRuby.TokenId);
                Assert.Equal(token.ProgressPath, actual.ProgressPath);
                Assert.Equal(token.BaseGeometry.AdvanceBounds, actual.BaseGeometry.AdvanceBounds);
            }
            var captions = scene.Lines.Where(row => row.Content.Lyric is null).ToArray();
            Assert.Equal(time is >= 200_000 and < 1_600_000 ? 2 : 0, captions.Length);
            Assert.All(captions, row =>
            {
                Assert.Equal(time >= 1_000_000, row.ExitReplica is not null);
                Assert.All(row.Frame.Tokens, token => Assert.Equal(ProgressSource.Unavailable, token.Source));
            });
            if (time is > 1_000_000 and < 1_600_000)
            {
                Assert.NotEmpty(prepared.ClusterTransforms);
                Assert.All(prepared.ClusterTransforms, change => Assert.Contains(captions, row => row.BindingId == change.Target.BindingId.Value));
            }
            Assert.Contains(F.Pixels(snapshot, prepared, renderer), value => value > 0);
        }
    }
}
