using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Execution;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class TransientStylePackageTests
{
    [Theory]
    [InlineData("tokenFamily", true)]
    [InlineData("baseToken", false)]
    public async Task 准备记录直接持有声明槽且零权重仍检查真实目标(string target, bool allowed)
    {
        var package = await V2RenderPackageHelper.CompileControllerAsync("""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record Data(GlowSlot Slot) : PreparedEffect;
            public sealed class PackEffect : IPureKaraokeEffect<Data>
            {
                public Data Declare(DeclareContext source) => new(source.GlowSlot("entry", 12, 4));
                public void Evaluate(in TextFrame frame, Data data, TextOutput output)
                {
                    var token = frame.Geometry[0].WithRuby;
                    output.Glow(token, TextState.Both, data.Slot, new GlowValue(ColorRgba.White), 0);
                    output.AddShadow(token, TextState.Unsung, new ShadowValue(ColorRgba.Black), .25);
                }
            }
            """, [CapabilityNames.StyleGlowTransient, CapabilityNames.StyleShadowTransient],
            outputs: [V2RenderPackageHelper.Output("style", "StyleModulation", target)]);
        var instance = package.CreateEffect("effect", new("entry"), new EffectBinding.Project(), 0);
        var snapshot = V2DirectAndMaterialPackageFixture.Snapshot(package.Definition.Contents, []);
        const string fingerprint = "glow-slots";
        snapshot = snapshot with { EffectInputsFingerprint = fingerprint };
        var factory = new PureFrameSourceFactory([instance], fingerprint, static () => new SkiaRenderPipeline());
        await using var session = await factory.CreateAsync(snapshot);
        if (!allowed)
        {
            var error = await Assert.ThrowsAsync<EffectFailureException>(async () =>
                await V2DirectAndMaterialPackageFixture.Prepare(session, snapshot));
            Assert.Equal("UndeclaredPackageOutput", error.Code);
            return;
        }
        var frame = await V2DirectAndMaterialPackageFixture.Prepare(session, snapshot);
        Assert.Equal(2, frame.TransientGlows.Length);
        Assert.All(frame.TransientGlows, item => Assert.Equal("entry", item.Write.SlotId));
        Assert.Equal(.25, Assert.Single(frame.TransientShadows).Write.Weight);
        Assert.Empty(frame.ConflictDiagnostics);
    }
}
