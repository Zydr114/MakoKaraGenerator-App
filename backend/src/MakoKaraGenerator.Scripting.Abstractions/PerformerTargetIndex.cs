using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting;

/// <summary>按源顺序建立反查表，并为不同的有序演唱者序列分配唯一编号。</summary>
internal sealed class PerformerTargetIndex<TId> where TId : struct
{
    private readonly Dictionary<TId, int> _groups = [];
    private readonly HashSet<(int Group, PerformerId Performer)> _members = [];
    private readonly Dictionary<PerformerId, ImmutableArray<TId>> _targets = [];

    internal static PerformerTargetIndex<TId> Create<TSource>(ImmutableArray<TSource> sources,
        Func<TSource, TId> getId, Func<TSource, ImmutableArray<PerformerId>> getPerformers)
    {
        var index = new PerformerTargetIndex<TId>();
        Dictionary<(int Prefix, PerformerId Next), int> sequences = [];
        Dictionary<PerformerId, ImmutableArray<TId>.Builder> targets = [];
        foreach (var source in sources)
        {
            var id = getId(source);
            int group = 0; // 空序列，追加同一身份到同一前缀总是得到相同编号。
            var performers = getPerformers(source);
            foreach (var performer in performers)
            {
                var prefix = (group, performer);
                if (!sequences.TryGetValue(prefix, out group))
                {
                    group = sequences.Count + 1;
                    sequences.Add(prefix, group);
                }
                if (!targets.TryGetValue(performer, out var matches))
                {
                    matches = ImmutableArray.CreateBuilder<TId>();
                    targets.Add(performer, matches);
                }
                matches.Add(id);
            }
            index._groups.Add(id, group);
            foreach (var performer in performers) index._members.Add((group, performer));
        }
        foreach (var (performer, matches) in targets)
            index._targets.Add(performer, matches.DrainToImmutable());
        return index;
    }

    internal ImmutableArray<TId> Find(PerformerId performer) => _targets.TryGetValue(performer, out var ids) ? ids : [];
    internal bool Has(TId id, PerformerId performer) =>
        _groups.TryGetValue(id, out int group) && _members.Contains((group, performer));
    internal bool Same(TId a, TId b) => _groups[a] == _groups[b];
}
