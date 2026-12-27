using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

public sealed class SharedVideoDecoderMultiLaneTests
{
    [Fact]
    public async Task MultiLaneSessionWithSharedBackgroundResolverOpensOnlyOneVideoDecoder()
    {
        var provider = new CountingVideoProvider();
        var project = Project.Create(
            "shared-video",
            Composition.Create(64, 36, FrameRate.Fps30, outputDurationUs: 500_000),
            LyricsDocument.Create([])) with
        {
            Background = BackgroundSource.ForVideo("/tmp/synthetic-video.mp4"),
        };
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(
            compiler,
            provider,
            renderBackend: "cpu",
            graphPixelChecks: false,
            sharedBackgroundResolverFactory: shared => new BackgroundFrameSourceResolver(shared));

        await using (var session = await factory.CreateParallelAsync(snapshot, maxConcurrency: 4))
        {
            var concurrent = Assert.IsAssignableFrom<IConcurrentRenderFrameSession>(session);
            var renders = new List<Task<RenderFrame>>();
            for (int i = 0; i < 8; i++)
                renders.Add(await concurrent.BeginRenderAsync(RenderRequest.At(snapshot, i * 33_333)));
            var frames = await Task.WhenAll(renders);
            foreach (var frame in frames) frame.Dispose();
        }

        Assert.Equal(1, provider.OpenCount);
        Assert.Equal(1, provider.SourceDisposedCount);
        Assert.Equal(0, provider.ProviderDisposedCount);
    }

    private sealed class CountingVideoProvider : IVideoFrameProvider
    {
        private int _openCount;
        private int _sourceDisposed;
        private int _providerDisposed;

        public int OpenCount => Volatile.Read(ref _openCount);
        public int SourceDisposedCount => Volatile.Read(ref _sourceDisposed);
        public int ProviderDisposedCount => Volatile.Read(ref _providerDisposed);

        public IVideoFrameSource? Open(string path, out string? failureReason)
            => Open(path, out failureReason, CancellationToken.None);

        public IVideoFrameSource? Open(string path, out string? failureReason, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _openCount);
            failureReason = null;
            return new StubSource(this);
        }

        public void Dispose() => Interlocked.Increment(ref _providerDisposed);

        private sealed class StubSource(CountingVideoProvider owner) : IVideoFrameSource
        {
            private readonly byte[] _pixels = new byte[64 * 36 * 4];
            public long DurationUs => 1_000_000;
            public double FrameRate => 30.0;
            public int Width => 64;
            public int Height => 36;
            public string? LastError => null;

            public bool TryGetFrame(long sourceTimeUs, out VideoFrame? frame)
                => TryGetFrame(sourceTimeUs, Width, Height, out frame, CancellationToken.None);

            public bool TryGetFrame(long sourceTimeUs, out VideoFrame? frame, CancellationToken cancellationToken)
                => TryGetFrame(sourceTimeUs, Width, Height, out frame, cancellationToken);

            public bool TryGetFrame(long sourceTimeUs, int width, int height, out VideoFrame? frame, CancellationToken cancellationToken)
            {
                frame = new VideoFrame(Width, Height, Width * 4, _pixels);
                return true;
            }

            public void Dispose() => Interlocked.Increment(ref owner._sourceDisposed);
        }
    }
}
