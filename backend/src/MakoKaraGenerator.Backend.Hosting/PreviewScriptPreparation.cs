using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>
/// 一次正式工程建流的脚本准备。在 Writer 外与固定资源准备重叠，只提交给同一个编译器和快照。
/// 此阶段不创建输入目录、不执行脚本，授权和部署检查仍由实际取用的 Worker 完成。
/// </summary>
public sealed class PreviewScriptPreparation(IScriptCompilationService compiler, CancellationToken cancellationToken) : IAsyncDisposable
{
    private readonly CancellationTokenSource _lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
    private readonly object _gate = new();
    private Task<PreparedScriptCompilation>? _work;
    private ProjectSnapshot? _snapshot;
    private bool _disposed;

    /// <summary>已通过工程会话所有权、版本和关闭检查后启动一次。</summary>
    public void Start(ProjectSnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (_snapshot is not null) throw new InvalidOperationException("同一次建流只允许准备一个工程。");
            _lifetime.Token.ThrowIfCancellationRequested();
            _snapshot = snapshot;
            if (!snapshot.Effects.Packages.Any(package => package.Files.Any(file => file.Role == "csharp"))) return;
            _lifetime.CancelAfter(TimeSpan.FromSeconds(45));
            var token = _lifetime.Token;
            _work = Task.Run(() => WorkerProcessProxy.CompileScriptClosureAsync(snapshot, compiler, token), token);
        }
    }

    internal Task<PreparedScriptCompilation>? Match(ProjectSnapshot snapshot, IScriptCompilationService? service)
    {
        lock (_gate)
            return !_disposed && ReferenceEquals(snapshot, _snapshot) && ReferenceEquals(service, compiler) ? _work : null;
    }

    /// <summary>捕获被拒、取消或 Worker 失败时同样回收进行中的编译，不覆盖主要错误。</summary>
    public async ValueTask DisposeAsync()
    {
        Task? pending;
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            pending = _work;
            _work = null;
            _snapshot = null;
        }
        try
        {
            if (pending is not null)
            {
                if (!pending.IsCompleted) await _lifetime.CancelAsync().ConfigureAwait(false);
                await pending.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
            }
        }
        finally { _lifetime.Dispose(); }
    }
}

internal sealed record PreparedScriptCompilation(ScriptCompilationIdentity Identity,
    List<(ScriptCompilationInput Input, ScriptCompilationResult Result)> Compilations);
