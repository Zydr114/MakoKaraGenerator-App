using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class ShutterPreparationTests
{
    internal static RenderRequest Request(int count = 4, bool transparent = true, BackgroundSource? background = null,
        long timeUs = 50_000, long durationUs = 100_000, double angle = 180)
    {
        var project = Project.Create("Shutter", Composition.Create(64, 32, FrameRate.Fps25, outputDurationUs: durationUs) with
        { MotionBlur = new() { Enabled = true, SampleCount = count, ShutterAngle = angle } }, background: background);
        return RenderRequest.At(ProjectSnapshot.FromProject(project), timeUs) with { TransparentBackground = transparent };
    }

    internal sealed class Source(ProjectSnapshot snapshot) : IEvaluatedFrameSource
    {
        public List<long> Times { get; } = [];
        public ImmutableArray<long> CutTimesUs { get; init; } = [];
        public int Scopes { get; private set; }
        public int Closed { get; private set; }
        public CancellationTokenSource? Cancel { get; init; }
        public Func<long, bool> Visible { get; init; } = static _ => true;
        public int Limit { get; init; } = 100;
        public bool Mismatch { get; init; }
        public IDisposable BeginExposure() { Scopes++; return new Lease(this); }
        private sealed class Lease(Source source) : IDisposable { public void Dispose() => source.Closed++; }
        public ValueTask<PreparedRenderFrame> PrepareAsync(long timeUs, OutputMode outputMode, RenderTarget target,
            CancellationToken cancellationToken = default)
        {
            Times.Add(timeUs);
            var frame = new PreparedRenderFrame(snapshot, timeUs, outputMode, Mismatch ? new() { PixelWidth = 1, PixelHeight = 1 } : target,
                LyricSceneSampler.SampleFrame(snapshot, timeUs, cancellationToken), []);
            Cancel?.Cancel();
            if (Visible(timeUs))
                frame = frame.WithVisualOutput([new(new("owner"), new("spot"), OverlayLayer.AboveText,
                    [new(new(32, 16), 8, ColorRgba.White)])], [], new(Limit));
            return ValueTask.FromResult(frame);
        }
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    [Fact]
    public async Task OneScopePerExposureWithCutAndCenterEvaluationOutsideThePixelSamples()
    {
        var request = Request();
        await using var source = new Source(request.Project) { CutTimesUs = [50_000] };
        var result = await PreparedShutterExposure.PrepareAsync(request, source, includeCenter: true);
        Assert.Equal([51_250L, 53_750, 56_250, 58_750, 50_000], source.Times);
        Assert.Equal(4, result.Exposure!.Samples.Length);
        Assert.Equal(request.TimeUs, result.PreparedFrame!.TimeUs);
        Assert.Equal((1, 1), (source.Scopes, source.Closed));
        PreparedRenderFrame.ValidateRequest(result);
        Assert.Throws<PreparedFrameException>(() => PreparedRenderFrame.ValidateRequest(result with { TimeUs = 1 }));
        Assert.Throws<PreparedFrameException>(() => PreparedRenderFrame.ValidateRequest(result with { TransparentBackground = false }));
        Assert.Throws<PreparedFrameException>(() => PreparedRenderFrame.ValidateRequest(result with { Project = Request().Project }));
        Assert.Throws<PreparedFrameException>(() => PreparedRenderFrame.ValidateRequest(result with { Target = new() { PixelWidth = 1, PixelHeight = 1 } }));
        Assert.Throws<PreparedFrameException>(() => PreparedShutterExposure.ResolveForDrawing(result with { Exposure = null }));
    }

    [Theory]
    [InlineData(1, 180, 1, 0)]
    [InlineData(8, 0, 1, 0)]
    [InlineData(3, 180, 3, 1)]
    [InlineData(8, 180, 9, 1)]
    public async Task NoDuplicateCenterAndNoExposureOverheadForDisabledShutter(int count, double angle, int calls, int scopes)
    {
        var request = Request(count, angle: angle);
        await using var source = new Source(request.Project);
        var result = await PreparedShutterExposure.PrepareAsync(request, source, includeCenter: true);
        Assert.Equal(request.TimeUs, result.PreparedFrame!.TimeUs);
        Assert.Equal(calls, source.Times.Count);
        Assert.Equal(scopes, source.Scopes);
        Assert.Equal(scopes, source.Closed);
    }

    [Fact]
    public async Task AggregateBudgetMisboundTargetsAndCancellationReleaseTheWholeScope()
    {
        var request = Request();
        await using var limited = new Source(request.Project) { Limit = 2 };
        Assert.Equal("VisualOutputBudgetExceeded", (await Assert.ThrowsAsync<PreparedFrameException>(() =>
            PreparedShutterExposure.PrepareAsync(request, limited).AsTask())).Code);
        Assert.Equal(1, limited.Closed);
        await using var incorrect = new Source(request.Project) { Mismatch = true };
        Assert.Equal("PreparedInputsMismatch", (await Assert.ThrowsAsync<PreparedFrameException>(() =>
            PreparedShutterExposure.PrepareAsync(request, incorrect).AsTask())).Code);
        Assert.Equal(1, incorrect.Closed);
        using var stop = new CancellationTokenSource();
        await using var cancelled = new Source(request.Project) { Cancel = stop };
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            PreparedShutterExposure.PrepareAsync(request with { CancellationToken = stop.Token }, cancelled).AsTask());
        Assert.Single(cancelled.Times);
        Assert.Equal(1, cancelled.Closed);
    }
}
