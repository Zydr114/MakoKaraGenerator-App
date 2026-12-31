using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class PreviewScriptPreparationTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task EarlyCompilationIsScopedToOneSnapshotAndCompilerAndDrainedOnCancellation(bool cancelCaller)
    {
        var package = MixedEffectPackageFixture.Contents();
        var project = Project.Create("preview", new(), LyricsDocument.Create([])) with
        {
            Effects = new([package], [new()
            {
                Id = "first", Name = "first", PackageId = package.PackageId, Revision = package.Revision,
                ExportId = "controller",
            }]),
        };
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiler = new WaitingCompiler();
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        await using var scripts = new PreviewScriptPreparation(compiler, cancellation.Token);
        scripts.Start(snapshot);
        await compiler.Entered.Task.WaitAsync(cancellation.Token);
        var pending = Assert.IsAssignableFrom<Task<PreparedScriptCompilation>>(scripts.Match(snapshot, compiler));
        Assert.Null(scripts.Match(snapshot with { }, compiler));
        Assert.Null(scripts.Match(snapshot, new WaitingCompiler()));
        Assert.Throws<InvalidOperationException>(() => scripts.Start(snapshot));
        if (cancelCaller) await cancellation.CancelAsync();
        await scripts.DisposeAsync();
        Assert.True(pending.IsCanceled);
        Assert.Null(scripts.Match(snapshot, compiler));
        Assert.Throws<ObjectDisposedException>(() => scripts.Start(snapshot));
    }

    [Fact]
    public async Task NoCompilerWorkForStaticProject()
    {
        var snapshot = ProjectSnapshot.FromProject(Project.Create("static", new(), LyricsDocument.Create([])));
        var compiler = new WaitingCompiler();
        await using var scripts = new PreviewScriptPreparation(compiler, CancellationToken.None);
        scripts.Start(snapshot);
        Assert.Null(scripts.Match(snapshot, compiler));
        Assert.False(compiler.Entered.Task.IsCompleted);
    }

    private sealed class WaitingCompiler : IScriptCompilationService
    {
        public ScriptCompilationIdentity Identity { get; } = new("v1", "options", new('0', 64), new('1', 64), "engine", "rules");
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public async Task<ScriptCompilationResult> CompileAsync(IEnumerable<ScriptSource> sources,
            IEnumerable<string> entryTypes, CancellationToken cancellationToken = default)
        {
            Entered.TrySetResult();
            await Task.Delay(Timeout.Infinite, cancellationToken);
            throw new InvalidOperationException();
        }
    }
}
