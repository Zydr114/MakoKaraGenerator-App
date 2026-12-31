using System.Security.Cryptography;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using SkiaSharp;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

// ProjectRenderSession is internal to Runtime.Hosting and only visible to this test assembly.
public sealed class ProjectRenderSessionLifetimeTests
{
    [Theory]
    [InlineData(false)] [InlineData(true)]
    public async Task 两个取消入口都解除进行中的准备并让关闭等待所有权安全点(bool requestToken)
    {
        var snapshot = Snapshot(); var source = new WaitingSource();
        await using var session = new ProjectRenderSession(snapshot, new SkiaRenderPipeline(), source, null, [], [], null, null);
        using CancellationTokenSource cancellation = new(TimeSpan.FromSeconds(5));
        var request = RenderRequest.At(snapshot, 300_000);
        Task render = session.RenderAsync(requestToken ? request with { CancellationToken = cancellation.Token } : request,
            requestToken ? default : cancellation.Token).AsTask();
        await source.Entered.Task.WaitAsync(TimeSpan.FromSeconds(3));
        Task closing = session.DisposeAsync().AsTask();
        Assert.False(closing.IsCompleted); Assert.Equal(0, source.Disposed);
        cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => render.WaitAsync(TimeSpan.FromSeconds(3)));
        await closing.WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(1, source.Disposed);
        await session.DisposeAsync(); Assert.Equal(1, source.Disposed);
    }

    [Fact]
    public async Task 独立准备池全部释放且保留首个和后续清理异常()
    {
        var firstError = new IOException("first");
        var secondError = new InvalidOperationException("second");
        var first = new WaitingSource(() => throw firstError);
        var second = new WaitingSource(() => throw secondError);
        bool released = false;
        var session = new ProjectRenderSession(Snapshot(),
            [new(new SkiaRenderPipeline(), null, [], [], null, null, null)], null,
            new ActionDisposable(() => released = true), false, false, prepareSources: [first, second]);
        var failure = await Assert.ThrowsAsync<IOException>(() => session.DisposeAsync().AsTask());
        Assert.Same(firstError, failure);
        Assert.Equal(new Exception[] { firstError, secondError }, Assert.IsType<Exception[]>(failure.Data["RuntimeCleanupFailures"]));
        Assert.True(released);
        await session.DisposeAsync();
        Assert.Equal(1, first.Disposed);
        Assert.Equal(1, second.Disposed);
    }

    [Fact]
    public async Task 释放继续回收真实图片原生集合和预算并保留首个及全部清理错误()
    {
        using var native = CompiledPackageGraphExports.Compile(EffectPackageDefinition.Read(ImagePackage()));
        var input = new GraphInputDefinition("fixed", GraphInputSource.ResourceImage, ShaderSurfaceKind.Color, true,
            GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas, resourceId: "images/dot.png");
        var surface = native.GetImageInput(input, new(new(0, 0, 8, 8), input.Space, SceneMatrix.Identity, 1, 1)).Surface;
        using var budget = new ImageSurfaceBudgetSession(); var held = budget.HoldFixedImages([surface]);
        List<string> releases = []; var sourceError = new InvalidOperationException("source-cleanup"); var leaseError = new IOException("lease-cleanup");
        var source = new WaitingSource(() => { releases.Add("source"); Assert.Equal(256, budget.Usage.EstimatedBytes); throw sourceError; });
        var lease = new ActionDisposable(() =>
        {
            releases.Add("fixed-images"); Assert.Equal(8, surface.Image.Width); Assert.Equal((8, 8), native.GetImagePixelSize("images/dot.png"));
            held.Dispose(); throw leaseError;
        });
        var failure = await Assert.ThrowsAsync<InvalidOperationException>(() => ProjectRenderSession.ReleaseAsync(
            source, null, null, lease, [surface], [native], budget).AsTask());
        Assert.Same(sourceError, failure); Assert.Equal(["source", "fixed-images"], releases);
        Assert.Equal(new Exception[] { sourceError, leaseError }, Assert.IsType<Exception[]>(failure.Data["RuntimeCleanupFailures"]));
        Assert.Throws<ObjectDisposedException>(() => surface.Image);
        Assert.Throws<ObjectDisposedException>(() => native.GetImagePixelSize("images/dot.png"));
        Assert.Throws<ObjectDisposedException>(() => budget.BeginFrame()); Assert.Equal(0, budget.Usage.EstimatedBytes);
    }

    private static ProjectSnapshot Snapshot()
    {
        var line = LyricLine.Create("row", "歌词", new(0, 700_000), TimingStatus.Edited,
            [LyricToken.Create("token", "歌词", new(0, 700_000), TimingStatus.Edited)]);
        var project = Project.Create("独立正式宿主", Composition.Create(320, 180, FrameRate.Fps30, outputDurationUs: 700_000),
            LyricsDocument.Create([line]), styleOverride: new() { FontFamilyName = "Noto Sans CJK SC", FontSizePx = 40, Stroke = null, Shadow = null });
        return ProjectSnapshot.FromProject(project);
    }

    private static EffectPackageContents ImagePackage()
    {
        const string path = "images/dot.png"; var contents = MixedEffectPackageFixture.Contents();
        using var bitmap = new SKBitmap(8, 8); bitmap.Erase(new SKColor(240, 120, 20));
        using var image = SKImage.FromBitmap(bitmap); using var data = image.Encode(SKEncodedImageFormat.Png, 100); byte[] bytes = data.ToArray();
        var files = contents.Files.ToDictionary(file => file.Path, file => file.Content.ToArray()); files.Add(path, bytes);
        var manifest = JsonNode.Parse(contents.Manifest.AsSpan())!.AsObject();
        manifest["files"]!.AsArray().Add(new JsonObject { ["path"] = path, ["role"] = "image", ["sha256"] = Convert.ToHexStringLower(SHA256.HashData(bytes)) });
        return EffectPackageContents.Create(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files), contents.Profile);
    }

    private sealed class ActionDisposable(Action release) : IDisposable { public void Dispose() => release(); }
    private sealed class WaitingSource(Action? release = null) : IEvaluatedFrameSource
    {
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int Disposed { get; private set; }
        public async ValueTask<PreparedRenderFrame> PrepareAsync(long timeUs, OutputMode outputMode, RenderTarget target, CancellationToken cancellationToken = default)
        {
            Entered.TrySetResult(); await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            throw new InvalidOperationException("The controlled preparation must be cancelled.");
        }
        public ValueTask DisposeAsync() { Disposed++; release?.Invoke(); return ValueTask.CompletedTask; }
    }
}
