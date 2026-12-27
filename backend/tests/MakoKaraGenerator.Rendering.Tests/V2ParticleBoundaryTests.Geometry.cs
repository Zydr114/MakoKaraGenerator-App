using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class V2ParticleBoundaryTests
{
    private static readonly string[] GeometryOutputs = ["particles.continuous", "particles.sources.v2", "particles.attachment", "visuals.dots"];

    [Fact]
    public async Task GeometryParticle_Path_按弧长遍历画布并在倒序跳转后保留解析拖尾()
    {
        var snapshot = GeometryEmitter("Path(new Path2Builder().MoveTo(new(30,50)).LineTo(new(230,50)).Build())", "FollowPath");
        await using var session = await Factory(snapshot, await Compile(snapshot)).CreateAsync(snapshot);
        var frame = await Prepare(session, snapshot, 1_100_000);
        var first = frame.V2Particles[0];
        Assert.Equal(EmitterSourceKind.Path, Assert.IsType<ParticleSource.Canvas>(first.Source).Kind);
        Close(new(30, 50), first.Birth.BirthPosition);
        Close(new(30 + (1_100_000 - first.BirthUs) / 10000d, 50), first.Position);
        var trail = frame.V2ParticleSnapshots.Single().Trails[0].Samples;
        Assert.True(trail.Length > 2);
        foreach (var point in trail) Close(new(30 + (point.TimeUs - first.BirthUs) / 10000d, 50), point.Position);
        Assert.Equal(0, frame.V2AnchorStatistics.UniqueTimes);
        await Prepare(session, snapshot, 600_000);
        await Prepare(session, snapshot, 2_500_000);
        var repeat = await Prepare(session, snapshot, 1_100_000);
        Assert.Equal(frame.V2Particles.ToArray(), repeat.V2Particles.ToArray());
        Assert.Equal(Pixels(snapshot, frame), Pixels(snapshot, repeat));
    }

    [Fact]
    public async Task GeometryParticle_Mesh_独立网格不受歌词可见性影响()
    {
        var snapshot = GeometryEmitter("Mesh(Mesh.Grid(new(10,20,50,60),2,2))", "DetachAtBirth");
        await using var session = await Factory(snapshot, await Compile(snapshot)).CreateAsync(snapshot);
        var frame = await Prepare(session, snapshot, 1_200_000);
        Assert.NotEmpty(frame.V2Particles);
        Assert.All(frame.V2Particles, particle =>
        {
            Assert.Equal(EmitterSourceKind.Mesh, Assert.IsType<ParticleSource.Canvas>(particle.Source).Kind);
            Assert.InRange(particle.Position.X, 10, 50);
            Assert.InRange(particle.Position.Y, 20, 60);
        });
    }

    [Theory]
    [InlineData("GlyphOutline()", "DetachAtBirth", "Canvas")]
    [InlineData("GlyphInterior()", "FollowTarget", "Local")]
    [InlineData("SweepInk()", "FollowTarget", "Plane25D")]
    [InlineData("GlyphOutline(source.Indexes.Layout.GetBaseAt(0,new SourceFilter.Project()).Tokens[0].Clusters[0].Target)", "FollowTarget", "Canvas")]
    public async Task GeometryParticle_Glyph_取真实轮廓或笔画并按装载映射跟随(string source, string attachment, string space)
    {
        var snapshot = GeometryEmitter(source, attachment, space);
        await using var session = await Factory(snapshot, await Compile(snapshot)).CreateAsync(snapshot);
        var frame = await Prepare(session, snapshot, 475_000);
        Assert.NotEmpty(frame.V2Particles);
        bool follows = attachment == "FollowTarget";
        foreach (var particle in frame.V2Particles)
        {
            var birth = particle.Birth;
            double dx = follows ? (frame.TimeUs - birth.BirthUs) / 10000d : 0;
            Close(new(birth.BirthPosition.X + dx, birth.BirthPosition.Y), particle.Position);
            var trail = frame.V2ParticleSnapshots.Single().Trails.Single(t => t.Id == birth.Id);
            foreach (var sample in trail.Samples)
            {
                double distance = follows ? (sample.TimeUs - birth.BirthUs) / 10000d : 0;
                Close(new(birth.BirthPosition.X + distance, birth.BirthPosition.Y), sample.Position);
            }
        }
        var repeat = await Prepare(session, snapshot, 475_000);
        Assert.Equal(frame.V2Particles.ToArray(), repeat.V2Particles.ToArray());
        var gone = await Prepare(session, snapshot, 1_500_000);
        Assert.NotEmpty(gone.V2ParticleSnapshots.Single().Births.Births);
        Assert.Equal(!follows, !gone.V2Particles.IsEmpty);
    }

    [Fact]
    public async Task GeometryParticle_HoldLast_精确回查所属装载末帧而非前一次请求()
    {
        var snapshot = GeometryEmitter("GlyphOutline()", "FollowTarget", "Canvas", hold: true);
        await using var session = await Factory(snapshot, await Compile(snapshot)).CreateAsync(snapshot);
        var gone = await Prepare(session, snapshot, 1_500_000);
        Assert.NotEmpty(gone.V2Particles);
        var last = await Prepare(session, snapshot, 999_999);
        Assert.Equal(last.V2Particles.Select(p => p.Position), gone.V2Particles.Select(p => p.Position));
    }

    private static ProjectSnapshot GeometryEmitter(string expression, string attachment, string space = "Canvas", bool hold = false)
    {
        string code = $$"""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record GeoData : PreparedEffect;
            public sealed class GeoEmitter : IPureKaraokeEffect, IPureVisualEffect
            {
                public PreparedEffect Declare(DeclareContext source) => new GeoData
                {
                    Particles = new([new(new("geo"), new([new(new(0,490000),40,40)], [new(0,490000)]),
                        new ParticleSpec { LifetimeUs = 2000000, SizePx = 4, Color = new(1,0,0,1),
                            SeedStreamKey = "geometry", TrailDurationUs = 25000 },
                        CursorAnchorMode.AdvanceCenter, BridgePolicy.Jump)
                    {
                        Source = EmitterSource.{{expression}}, Attachment = Attachment.{{attachment}}, Space = ParticleSpace.{{space}},
                        HoldLastAnchor = {{(hold ? "true" : "false")}}
                    }], [])
                };
                public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
                {
                    foreach (var token in frame.Geometry)
                        output.AppendTransform(token.WithRuby, Affine2.Translation(frame.TimeUs / 10000d, 0));
                }
                public void EvaluateVisuals(in VisualFrame frame, PreparedEffect data, VisualOutput output)
                {
                    foreach (var particle in frame.Particles.Alive) frame.Particles.GetTrail(particle.Id);
                }
            }
            """;
        byte[] bytes = Encoding.UTF8.GetBytes(code);
        string[] requires = [.. GeometryOutputs, "geometry.outline", "sweep.ink", "token.affine"];
        byte[] manifest = JsonSerializer.SerializeToUtf8Bytes(new
        {
            packageVersion = 3, packageId = "makokara.tests.geometry", name = "Particle geometry", version = "1.0.0",
            sdkVersion = "2.10.0", shaderProfile = "skia-ganesh-3.119.4-v2", requires,
            lineExit = new { durationUs = 0 }, emitters = new[] { new { id = "geo", kind = "cursor", maxLifetimeUs = 2000000 } },
            parameters = Array.Empty<object>(),
            files = new[] { new { path = "src/GeoEmitter.cs", role = "csharp", sha256 = Convert.ToHexStringLower(SHA256.HashData(bytes)) } },
            exports = new[] { new { id = "geo", kind = "controller", name = "Geo", entryType = "GeoEmitter", parameters = Array.Empty<string>(),
                bindingKinds = ProjectBindingKinds, outputs = new[] {
                    new { id = "geo", kind = "Overlay", target = "canvas", requires = GeometryOutputs, dependsOn = Array.Empty<string>() },
                    new { id = "move", kind = "VisualTransform", target = "tokenFamily", requires = Array.Empty<string>(), dependsOn = Array.Empty<string>() }
                } } },
        });
        var package = EffectPackageContents.CreateSupported(manifest, [KeyValuePair.Create("src/GeoEmitter.cs", (ReadOnlyMemory<byte>)bytes)]);
        return ProjectSnapshot.FromProject(BoundaryProject() with { Effects = new([package], [Instance(package, "geo")]) });
    }
}
