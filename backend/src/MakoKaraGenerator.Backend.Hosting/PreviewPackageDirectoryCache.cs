using System.Collections.Immutable;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>工程会话只记住上一份仍在使用的只读包目录，不持有目录或任何媒体租约。</summary>
internal sealed class PreviewPackageDirectoryCache
{
    private WeakReference<Entry>? _last;

    internal sealed class Entry(ImmutableArray<EffectPackageContents> packages, ProjectRuntimePackageGrant[] grants, string root)
    {
        internal ImmutableArray<EffectPackageContents> Packages { get; } = packages;
        internal ProjectRuntimePackageGrant[] Grants { get; } = grants;
        internal BackendPreparedProjectRuntimeInput.SharedState State { get; } = new(root, null, null);
    }

    internal sealed class Lease(Entry entry, IDisposable reference) : IDisposable
    {
        internal ProjectRuntimePackageGrant[] Grants => entry.Grants;
        public void Dispose() => reference.Dispose();
    }

    internal Lease Publish(ImmutableArray<EffectPackageContents> packages, ProjectRuntimePackageGrant[] grants, string root)
    {
        var entry = new Entry(packages, grants, root);
        Lease lease = new(entry, entry.State.Acquire());
        Volatile.Write(ref _last, new(entry));
        return lease;
    }

    internal async ValueTask<Lease?> TryAcquireAsync(ImmutableArray<EffectPackageContents> packages, CancellationToken token)
    {
        if (Volatile.Read(ref _last) is not { } weak || !weak.TryGetTarget(out var entry)
            || packages.Length != entry.Packages.Length) return null;
        for (int i = 0; i < packages.Length; i++)
            if (!ReferenceEquals(packages[i], entry.Packages[i])) return null;
        // 上一代的引用可能正在归还。必须先独立持有目录再检查磁盘上的实际内容。
        if (entry.State.TryAcquire() is not { } reference) return null;
        try
        {
            EffectPackageContentUsage usage = new();
            for (int i = 0; i < packages.Length; i++)
            {
                token.ThrowIfCancellationRequested();
                var expected = packages[i];
                var path = entry.Grants[i].DirectoryPath;
                var actual = await EffectPackageStorage.ReadDirectoryWithUsageAsync(
                    path, expected.Profile, null, usage, token).ConfigureAwait(false);
                if (actual.PackageId != expected.PackageId || actual.Revision != expected.Revision)
                    throw new EffectPackageException("EffectPackageContentMismatch", path, "固定预览包目录的内容已改变。");
            }
            token.ThrowIfCancellationRequested();
            return new(entry, reference);
        }
        catch { reference.Dispose(); throw; }
    }
}
