using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class V2WarpPackageTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Deformer跨包有序叠加且清空旧网格不清空变形(bool clear)
    {
        var first = DeformationPackage("first", """
            output.AppendDeformer(target, Deform.Wave(7, .05, .5));
            output.AppendDeformer(target, Deform.Bend(.002));
            """);
        var last = DeformationPackage("last", """
            output.AppendDeformer(target, Deform.Shear(.15, 0));
            output.AppendDeformer(target, Deform.Displace(Deform.CurlField(.005, 14), 1));
            """);
        var warp = Package();
        var snapshot = Snapshot([first, last, warp], [Instance(first, "first"),
            Instance(warp, "warp", new { clear = clear ? 1 : 0 }), Instance(last, "last")]);
        var compiled = await Compile(snapshot, Compiler());
        await using var session = await Factory(snapshot, compiled).CreateAsync(snapshot);
        var frame = await Prepare(session, snapshot, TimeUs);
        var binding = Assert.Single(frame.TextWarps);
        Assert.Equal(clear, binding.Value is null);
        Assert.Equal(4, binding.Deformers.Length);
        Assert.Empty(frame.ConflictDiagnostics.Where(d => d.Code != "WarpOverride"));
        var token = Assert.Single(frame.FinalGeometry);
        var geometry = token.FamilyGeometry;
        var mapping = Assert.IsType<TextGeometryMapping>(geometry.Mapping);
        Assert.Equal(binding.Deformers, mapping.Steps.OfType<TextGeometryMapping.Deformer>());
        Assert.Equal(!clear, mapping.Steps[0] is TextGeometryMapping.Grid);
        var center = geometry.AdvanceBounds.Center;
        Assert.True(geometry.TryMapBack(geometry.MapPoint(center), out var local));
        Close(center, local);
        Assert.All(token.Clusters, cluster => Close(geometry.MapPoint(center), cluster.Geometry.MapPoint(center)));
        var pixels = Pixels(snapshot, frame);
        Assert.True(DifferentPixels(Pixels(snapshot, Baseline(frame)), pixels) > 20);
        _ = await Prepare(session, snapshot, 230_000_000);
        var repeated = await Prepare(session, snapshot, TimeUs);
        Assert.Equal(pixels, Pixels(snapshot, repeated));
    }

    [Theory]
    [InlineData(false, "UndeclaredCapability")]
    [InlineData(true, "InvalidDeformerFold")]
    public async Task Deformer拒绝越权和折叠并保留包归属(bool declared, string code)
    {
        var package = DeformationPackage("failure", "output.AppendDeformer(target, Deform.Bend(1));", declared);
        var snapshot = Snapshot([package], [Instance(package, "failure")]);
        var compiled = await Compile(snapshot, Compiler());
        await using var session = await Factory(snapshot, compiled).CreateAsync(snapshot);
        var error = await Assert.ThrowsAsync<EffectFailureException>(async () => await Prepare(session, snapshot, TimeUs));
        Assert.Equal(code, error.Code);
        Assert.Equal("failure", error.InstanceId.Value);
        Assert.Equal(Assert.Single(compiled.Effects).PackageIdentity, error.PackageIdentity);
    }

    private static EffectPackageContents DeformationPackage(string suffix, string body, bool declared = true)
        => V2RenderPackageHelper.CreateControllerContents($$"""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record Plan : PreparedEffect;
            public sealed class PackEffect : IPureKaraokeEffect
            {
                public PreparedEffect Declare(DeclareContext source) => new Plan();
                public void Evaluate(in TextFrame frame, PreparedEffect plan, TextOutput output)
                {
                    foreach (var token in frame.Geometry)
                    {
                        var geometry = token.FamilyGeometry;
                        var target = new TextTarget.Family(token.WithRuby);
                        var position = geometry.MapPoint(geometry.AdvanceBounds.Center);
                        if (geometry.TryMapBack(position, out var local))
                        {
                            {{body}}
                        }
                    }
                }
            }
            """, declared ? ["geometry.deformer"] : [],
            outputs: [V2RenderPackageHelper.Output("family", "VisualTransform", "tokenFamily")],
            packageId: "demo.deform." + suffix);
}
