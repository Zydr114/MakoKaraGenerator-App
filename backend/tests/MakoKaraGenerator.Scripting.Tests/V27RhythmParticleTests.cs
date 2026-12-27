using System.Collections.Immutable;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Particles.V2;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V27RhythmParticleTests
{
    private static readonly ParticleOwner Owner = new(new("rhythm"), null, "hash", 7, "inputs", "fixed");
    private static readonly ParticleSpec Spec = new()
    {
        LifetimeUs = 600_000, SizePx = 4, Color = ColorRgba.White, SeedStreamKey = "sparks", SpreadPx = 3,
    };
    private static readonly ParticleSchedule Plan = new([], [])
    {
        Rhythm = [new(new("beat"), EmitterSource.AudioBeat(new(70, 90), 2), Spec),
            new(new("onset"), EmitterSource.AudioOnset(new(10, 20)), Spec)],
    };

    private static AudioRhythm Rhythm() => AudioFeatures.NotAnalyzed
        .WithSpectrum(2_000_000, 100, (hop, bins) => bins[10] = hop % 25 == 0 ? 1 : 0, null, "fixed")
        .ForCapabilities(false, true).Rhythm;

    [Fact]
    public void StableRhythmEventIdentitiesDoNotRepeatAtSegmentJoins()
    {
        var rhythm = Rhythm();
        var catalog = EmissionSourceCatalog.Empty with { Rhythm = rhythm };
        var schedule = CompiledParticleSchedule.Compile(Plan, catalog, Owner);
        var all = schedule.ReadBirths(new(0, 1_999_999), new());
        Assert.Equal(12, all.Length);
        Assert.Equal(12, all.Select(row => row.Id).Distinct().Count());
        var second = schedule.ReadBirths(new(1_000_000, 1_999_999), new());
        var first = schedule.ReadBirths(new(0, 999_999), new());
        Assert.Equal(all, first.Concat(second));
        var atJoin = schedule.ReadBirths(new(1_000_000, 1_000_000), new());
        Assert.Equal(3, atJoin.Length);
        foreach (var row in atJoin)
        {
            var canvas = Assert.IsType<ParticleSource.Canvas>(row.Source);
            var isBeat = canvas.Kind == EmitterSourceKind.AudioBeat;
            Assert.Equal(isBeat ? new(70, 90) : new Point2(10, 20), canvas.Origin);
            Assert.Equal((isBeat ? rhythm.Beats() : rhythm.Onsets())[2].EventId, row.EventId);
            Assert.False(canvas.BindingId.IsValid);
        }
        var births = atJoin.Select(row => ParticleKinematics.ResolveBirth(row,
            ((ParticleSource.Canvas)row.Source).Origin, Owner)).ToImmutableArray();
        var frame = new ParticleFrame(Owner.InstanceId, 1_000_000,
            [.. births.Select(b => ParticleKinematics.Evaluate(b, 1_000_000, Owner))], new(new(0, 1_000_000), births));
        Assert.NotEqual(frame.Alive[0].Position, frame.Alive[1].Position);
        Assert.Equal(3, schedule.ReadAlive(1_100_000, new()).Length);
        Assert.Equal(second.AsEnumerable(), CompiledParticleSchedule.Compile(Plan, catalog, Owner)
            .ReadBirths(new(1_000_000, 1_999_999), new()));
    }

    [Fact]
    public void MissingAnalysisProducesNoEventsAndBudgetsApplyBeforeExpandingParticles()
    {
        var missing = AudioFeatures.NotAnalyzed.ForCapabilities(false, true).Rhythm;
        var catalog = EmissionSourceCatalog.Empty with { Rhythm = missing };
        var absent = CompiledParticleSchedule.Compile(Plan, catalog, Owner);
        Assert.Empty(absent.ReadBirths(new(0, 3_000_000), new()));
        Assert.Throws<EffectFailureException>(() => CompiledParticleSchedule.Compile(Plan, EmissionSourceCatalog.Empty, Owner));
        var real = catalog with { Rhythm = Rhythm() };
        Assert.Equal("ParticlePrepareBudgetExceeded", Assert.Throws<EffectFailureException>(() =>
            CompiledParticleSchedule.Compile(Plan, real, Owner, new(burstRowLimit: 7))).Code);
        var schedule = CompiledParticleSchedule.Compile(Plan, real, Owner);
        Assert.Equal("EmissionRecordBudgetExceeded", Assert.Throws<EffectFailureException>(() =>
            schedule.ReadBirths(new(0, 0), new(birthLimit: 2))).Code);
        Assert.Throws<ArgumentOutOfRangeException>(() => EmitterSource.AudioOnset(default, 0));
    }

    [Fact]
    public void RhythmNeedsBothAnAudioGrantAndTheSpecificEmitterOutputGrant()
    {
        ContentCatalog content = new([], [], [], []);
        DeclareContext source = new(content, new(content, [], [], [], []), ParameterValues.Empty, AudioFeatures.NotAnalyzed,
            ResourceCatalog.Empty, 7, TimelineIndex.Empty, new(100, 100), Owner.InstanceId);
        var prepared = PreparedEffect.Empty with { Particles = Plan };
        ImmutableArray<string> output = ["particles.burst", "particles.sources.v2", "visuals.dots"];
        void Validate(ImmutableArray<string> grants, ImmutableArray<string> beatOutput) =>
            PreparedEffectDeclaration.Validate(prepared, source, grants,
                [new(new("beat"), "burst", 600_000), new(new("onset"), "burst", 600_000)],
                [new(new("beat"), beatOutput), new(new("onset"), output)]);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => Validate(output, output)).Code);
        var all = output.Add("audio.rhythm");
        Assert.Equal("UndeclaredPackageOutput", Assert.Throws<EffectOutputException>(() =>
            Validate(all, output.Remove("particles.sources.v2"))).Code);
        Validate(all, output);
    }
}
