using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class V2ParticleBoundaryTests
{
    [Fact]
    public async Task GeometryHistory_跨实例共用文字补算并按硬切和真实装载截断()
    {
        var package = TextPackage("""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed class BoundaryText : IPureKaraokeEffect, IPureVisualEffect
            {
                public PreparedEffect Declare(DeclareContext input)
                {
                    input.DeclareCut(750000);
                    input.DeclareCut(300000);
                    input.DeclareCut(300000);
                    input.DeclareHistory(3, 50000);
                    return PreparedEffect.Empty;
                }
                public void Evaluate(in TextFrame f, PreparedEffect data, TextOutput output)
                {
                    foreach (var group in f.GroupGeometry)
                        output.SetCamera(group.Target, Camera25D.Perspective(1.2));
                    foreach (var family in f.Geometry)
                    {
                        output.AppendTransform3D(family.WithRuby, Transform3D.RotateY(.15));
                        output.AppendTransform(family.WithRuby, Affine2.Translation(f.TimeUs / 100000.0, 0));
                    }
                }
                public void EvaluateVisuals(in VisualFrame frame, PreparedEffect data, VisualOutput output)
                {
                    foreach (var family in frame.FinalGeometry.Tokens)
                    {
                        var samples = frame.Geometry.SampleHistory(family.WithRuby, 3, 50000);
                        if (!samples.IsEmpty) _ = samples[0].Project(samples[0].AdvanceBounds.Center).Depth;
                        if (!samples.IsEmpty) _ = frame.Geometry.At(frame.TimeUs - 50000, family.WithRuby);
                    }
                }
            }
            """, ["token.affine", "geometry.history", "transform.25d"], ["tokenFamily", "group"], "2.8.0");
        var snapshot = ProjectSnapshot.FromProject(BoundaryProject() with
            { Effects = new([package], [Instance(package, "history-a"), Instance(package, "history-b")]) });
        var compiled = await Compile(snapshot);
        await using var session = await Factory(snapshot, compiled).CreateAsync(snapshot);
        Assert.Equal([300000L, 750000L], session.CutTimesUs.ToArray());
        using (session.BeginExposure())
        {
            Assert.Throws<InvalidOperationException>(() => session.BeginExposure());
            var first = await Prepare(session, snapshot, 620000);
            var next = await Prepare(session, snapshot, 670000);
            Assert.Equal(3, first.V2AnchorStatistics.UniqueTimes);
            Assert.Equal(4, next.V2AnchorStatistics.UniqueTimes);
            Assert.Equal(8, next.V2AnchorStatistics.TextCalls);
        }
        foreach (var (time, count) in new[] { (620000, 3), (750000, 0), (349999, 0), (350000, 1), (800000, 1), (620000, 3) })
        {
            var frame = await Prepare(session, snapshot, time);
            Assert.NotEmpty(frame.FinalGeometry);
            Assert.Equal(count, frame.V2AnchorStatistics.UniqueTimes);
            Assert.Equal(count * 2, frame.V2AnchorStatistics.TextCalls);
        }
    }
}
