using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering.Skia;
using Fixture = MakoKaraGenerator.Rendering.Tests.BaseMaterialPackageFixture;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class P8CompositeExposureTests
{
    private sealed class Limited(IEvaluatedFrameSource source) : IEvaluatedFrameSource
    {
        public async ValueTask<PreparedRenderFrame> PrepareAsync(long timeUs, OutputMode mode, RenderTarget target,
            CancellationToken cancellationToken = default)
        {
            var frame = await source.PrepareAsync(timeUs, mode, target, cancellationToken);
            Assert.Equal(8, Assert.Single(frame.Replacements).Mesh.Vertices.Length);
            return frame.WithOverlayOutput([], [], new(12));
        }

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    [Fact]
    public async Task ReplacementVerticesShareTheWholeExposureBudget()
    {
        var snapshot = P8CompositeShotTests.Snapshot(shutter: true);
        var compiled = await Fixture.Compile(snapshot);
        await using var source = await Fixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        await using var limited = new Limited(source);
        var request = RenderRequest.At(snapshot, 10_950_000) with { TransparentBackground = true };
        var error = await Assert.ThrowsAsync<PreparedFrameException>(() =>
            PreparedShutterExposure.PrepareAsync(request, limited).AsTask());
        Assert.Equal("VisualOutputBudgetExceeded", error.Code);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ThreePackagesResolveTransparentShutterAcrossSeekAndSegmentBoundary(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var snapshot = P8CompositeShotTests.Snapshot(shutter: true);
        var compiled = await Fixture.Compile(snapshot);
        Assert.True(compiled.Succeeded);
        var factory = Fixture.Factory(snapshot, compiled);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        var metal = Assert.Single(compiled.Packages, package => package.Definition.Contents.PackageId == "mako.shot.metal");
        using var native = CompiledPackageGraphExports.CompileWithDevice(metal.Definition, null, device);
        using var resources = new SceneImageEffectResources([], null,
            [native.CreateMaterialProgram(native.Resources.GetMaterial("ink"), Fixture.Bounds)]);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources, false, device, false, graphPixelChecks: false);
        await using var source = await factory.CreateAsync(snapshot);
        var direct = await Draw(source, 10_950_000);
        var last = await Draw(source, 11_200_000);
        Assert.False(direct.AsSpan().SequenceEqual(last));
        await Draw(source, 10_800_000);
        await Draw(source, 10_000_000);
        Assert.Equal(direct, await Draw(source, 10_950_000));
        await using var segment = await factory.CreateAsync(snapshot);
        Assert.Equal(last, await Draw(segment, 11_200_000));
        Assert.Equal(direct, await Draw(segment, 10_950_000));

        async Task<byte[]> Draw(IEvaluatedFrameSource session, long time)
        {
            var request = await PreparedShutterExposure.PrepareAsync(
                RenderRequest.At(snapshot, time) with { TransparentBackground = true }, session);
            var rows = request.Exposure!.Samples;
            Assert.Equal(8, rows.Length);
            int expected = time switch { 10_000_000 or 11_200_000 => 4, _ => 8 };
            Assert.Equal(expected, rows.Count(row => !row.Frame!.Replacements.IsEmpty));
            using var pixels = renderer.Render(request);
            Assert.False(pixels.DiagnosticSnapshot.HasError);
            Assert.Empty(pixels.MaterialDiagnostics);
            Assert.Empty(pixels.ImageEffectDiagnostics);
            Assert.True(TextSurfaceRenderingTests.Alpha(pixels, 0, pixels.Width) > 0);
            Assert.Equal(0, budget.Usage.ActiveSurfaces);
            return pixels.PixelMemory.ToArray();
        }
    }
}
