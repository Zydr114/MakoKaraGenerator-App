using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

internal sealed partial class AuthorWorkflowCoordinator(
    ResourceStore resources,
    ClientRequestReceiptStore receipts,
    ClientRegistry? clients,
    TemplateLibraryCoordinator templateLibrary,
    TimeProvider timeProvider,
    Func<string?> stateRoot,
    Func<bool> isHostStopping,
    Func<string> defaultRenderBackend,
    Func<ProjectSnapshot, string, BackendProjectRuntimeInputLease> createSampleInput,
    Func<string, EffectPackageReferenceDto, CancellationToken, Task<BackendOperationResult<EffectPackageContents>>> resolvePackage,
    AuthorJobServices jobs)
{
    private int _operations;
    private readonly TaskCompletionSource _drained = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private Task _cancellation = Task.CompletedTask;
    private bool _disposed;

    internal string? RootPath => _authorRoot;
    internal KeyedAsyncLockTable DraftLocks => _authorDraftLocks;
    internal int ActiveOperationCount { get { lock (_authorConfigurationGate) return _operations; } }

    private bool BeginOperation()
    {
        lock (_authorConfigurationGate)
        {
            if (_authorStopping != 0 || isHostStopping()) return false;
            _operations++;
            return true;
        }
    }

    private void EndOperation()
    {
        lock (_authorConfigurationGate)
        {
            if (--_operations == 0 && _authorStopping != 0) _drained.TrySetResult();
        }
    }

    private Operation? TryEnterOperation() => BeginOperation() ? new(this) : null;
    private sealed class Operation(AuthorWorkflowCoordinator coordinator) : IDisposable
    {
        public void Dispose() => coordinator.EndOperation();
    }

    private static BackendOperationResult<T> Closing<T>() =>
        AuthorReject<T>(BackendErrorCode.SessionClosing, "作者工作流正在停止。", "authorWorkflows");

    internal void StopAccepting()
    {
        lock (_authorConfigurationGate)
        {
            if (_authorStopping != 0) return;
            Volatile.Write(ref _authorStopping, 1);
            _cancellation = _authorStop.CancelAsync();
            if (_operations == 0) _drained.TrySetResult();
        }
    }

    internal Task DrainAsync()
    {
        lock (_authorConfigurationGate) return Task.WhenAll(_cancellation, _drained.Task);
    }

    public void Dispose()
    {
        StopAccepting();
        DrainAsync().GetAwaiter().GetResult();
        lock (_authorConfigurationGate)
        {
            if (_disposed) return;
            _disposed = true;
            _authorDraftLocks.Dispose();
            _authorStorageGate.Dispose();
            _scriptConfigurationIo.Dispose();
            _packageDownloadSlots.Dispose();
            _authorStop.Dispose();
        }
    }
}
