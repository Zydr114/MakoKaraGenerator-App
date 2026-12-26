using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using static MakoKaraGenerator.Rendering.Tests.V2RenderPackageHelper;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class V23SweepPackageTests
{
    [Fact]
    public async Task 真实控制器按多拍字素权重和独立注音查询前沿且跳转不重复首达()
    {
        var package = CreateControllerContents("""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed class PackEffect : IPureKaraokeEffect
            {
                public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;
                public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
                {
                    foreach (var cluster in frame.Clusters)
                    {
                        var field = frame.Sweep.Get(cluster.Target);
                        if (!field.IsAvailable) continue;
                        if (field.InGap && (field.Speed != 0 ||
                            !field.TryArrivalTime(field.Position, out var us) || us != 2000000 ||
                            !field.TryAge(field.Position, out var age) || age != frame.TimeUs - us ||
                            field.GetInkSpans(cluster).Length == 0)) continue;
                        output.MultiplyOpacity(cluster.Target, field.Progress);
                    }
                }
            }
            """, ["cluster.opacity", "sweep.ink"], outputs: new JsonArray(Output("opacity", "StyleModulation", "cluster", "cluster.opacity")));
        var token = LyricToken.Create("token", "O", new(500_000, 4_500_000), TimingStatus.Confirmed);
        var line = LyricLine.Create("line", token.Text, new(0, 5_000_000), TimingStatus.Confirmed, [token]) with
        {
            RubyAnnotations = [RubyAnnotation.Create("ruby", "token", "xy") with
            {
                Segments = [RubyTextSegment.Create("first", "x", new(1_000_000, 2_000_000), TimingStatus.Edited),
                    RubyTextSegment.Create("last", "y", new(3_000_000, 4_000_000), TimingStatus.Edited)],
            }],
        };
        var project = Project.Create("Sweep", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 5_000_000),
            LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
                { FontFamilyName = TestFonts.LigatureFfi, FontSizePx = 64 }));
        var snapshot = ProjectSnapshot.FromProject(project with
        {
            Effects = new([package], [new ProjectEffectInstance
            {
                Id = "sweep", Name = "sweep", PackageId = package.PackageId, Revision = package.Revision, ExportId = "effect",
            }]),
        });
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        foreach (long time in new long[] { 2_500_000, 1_500_000, 3_500_000, 2_500_000 })
        {
            var frame = await BaseMaterialPackageFixture.Prepare(source, snapshot, time);
            var sample = LyricSampler.SampleLine(line, time);
            var family = Assert.Single(frame.FinalGeometry);
            Assert.Equal(3, family.Clusters.Length);
            foreach (var unit in family.Clusters)
            {
                var progress = unit.Target.RubyId is null ? sample.Tokens[0].Progress : sample.RubySegments[unit.Utf16Start].Progress;
                Assert.Equal(progress, frame.GetClusterOpacity(unit.Target));
            }
        }
    }
}
