using System.Collections.Immutable;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Particles.V2;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V27GeometryParticleTests
{
    private static readonly ParticleOwner Owner = new(new("geometry"), null, "hash", 7, "inputs", "fixed");
    private static readonly CursorEmissionPlan Plan = new(new("shape"), new([new(new(0, 500_000), 40, 40)], [new(0, 500_000)]),
        new ParticleSpec { LifetimeUs = 600_000, SizePx = 4, Color = ColorRgba.White, SeedStreamKey = "sparks" },
        CursorAnchorMode.AdvanceCenter, BridgePolicy.Jump) { Source = EmitterSource.GlyphInterior(), Attachment = Attachment.FollowTarget };

    [Fact]
    public void GeometryGrantsAreEnforcedOnTheEmittingOutputAndPackage()
    {
        ContentCatalog content = new([], [], [], []);
        DeclareContext source = new(content, new(content, [], [], [], []), ParameterValues.Empty, AudioFeatures.NotAnalyzed,
            ResourceCatalog.Empty, 7, TimelineIndex.Empty, new(100, 100), Owner.InstanceId);
        ImmutableArray<string> output = ["particles.continuous", "particles.sources.v2", "particles.attachment", "visuals.dots"];
        void Validate(CursorEmissionPlan plan, ImmutableArray<string> grants, ImmutableArray<string> emitterOutput) =>
            PreparedEffectDeclaration.Validate(PreparedEffect.Empty with { Particles = new([plan], []) }, source, grants,
                [new(new("shape"), "cursor", 600_000)], [new(new("shape"), emitterOutput)]);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => Validate(Plan, output, output)).Code);
        var all = output.Add("geometry.outline");
        Validate(Plan, all, output);
        Assert.Equal("UndeclaredPackageOutput", Assert.Throws<EffectOutputException>(() =>
            Validate(Plan, all, output.Remove("particles.sources.v2"))).Code);
        Assert.Equal("UndeclaredPackageOutput", Assert.Throws<EffectOutputException>(() =>
            Validate(Plan, all, output.Remove("particles.attachment"))).Code);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() =>
            Validate(Plan with { Source = EmitterSource.SweepInk() }, all, output)).Code);
    }

    [Fact]
    public void InvalidCombinationsAndUnboundedPreparationAreRejected()
    {
        Assert.Throws<ArgumentException>(() => EmitterSource.Mesh(new([], [])));
        Assert.Throws<ArgumentException>(() => EmitterSource.Path(new([])));
        var mesh = EmitterSource.Mesh(Mesh.Grid(new(0, 0, 32, 32), 32, 32));
        CursorEmissionPlan[] invalid = [
            Plan with { Source = null },
            Plan with { Source = EmitterSource.AudioOnset(default) },
            Plan with { Source = mesh },
            Plan with { Source = mesh, Attachment = Attachment.DetachAtBirth, Space = ParticleSpace.Local },
            Plan with { Attachment = Attachment.FollowPath },
            Plan with { Attachment = Attachment.DetachAtBirth, HoldLastAnchor = true },
        ];
        foreach (var plan in invalid)
            Assert.Throws<EffectFailureException>(() => CompiledParticleSchedule.Compile(new([plan], []), EmissionSourceCatalog.Empty, Owner));
        var valid = Plan with { Source = mesh, Attachment = Attachment.DetachAtBirth };
        Assert.Equal("ParticlePrepareMemoryExceeded", Assert.Throws<EffectFailureException>(() =>
            CompiledParticleSchedule.Compile(new([valid], []), EmissionSourceCatalog.Empty, Owner, new(byteLimit: 60_000))).Code);
    }
}
