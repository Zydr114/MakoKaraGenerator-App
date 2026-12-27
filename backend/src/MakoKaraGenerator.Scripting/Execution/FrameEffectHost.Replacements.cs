using System.Collections.Immutable;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed partial class FrameEffectHost
{
    // 仅由主采样持有。历史几何和粒子锚点的文字补算不会参与本帧仲裁。
    internal sealed class ReplacementTransaction
    {
        private ReplacementGeometry? _geometry;
        private Dictionary<(BindingId, DrawUnitId), EffectConflictWriter>? _winners;
        private List<(EffectInstanceId Owner, ReplacementSelection Source)>? _requests;
        private int _charged;
        internal bool HasRequests => _requests is not null;

        internal void Request(SceneFrame scene, CompiledFrameEffect effect, TextWrite.Replacement write,
            Action<EffectConflictWriter, EffectConflictWriter, BindingId, ImmutableArray<DrawUnitId>> report)
        {
            _geometry ??= new(scene.LineGeometries, scene.TokenGeometries);
            _requests ??= [];
            _winners ??= [];
            var source = _geometry.Get(write.Target);
            if (_requests.Count >= ReplacementGeometry.MaximumRequests
                || source.DrawUnits.Length > ReplacementGeometry.MaximumUnits - _charged)
                throw new EffectOutputException("ReplacementBudgetExceeded", "跨实例替换申请或展开的真实绘制单元超过帧预算。");
            _charged += source.DrawUnits.Length;
            var writer = new EffectConflictWriter(effect.Id, effect.RuntimeHash, effect.PackageIdentity, write, 1);
            Dictionary<EffectConflictWriter, List<DrawUnitId>>? overlaps = null;
            foreach (var unit in source.DrawUnits)
            {
                var key = (source.BindingId, unit);
                if (_winners.TryGetValue(key, out var previous))
                {
                    if (previous.InstanceId == effect.Id)
                        throw new EffectOutputException("DuplicateReplacement", "同一实例不能重复申请相同的绘制单元。");
                    overlaps ??= [];
                    if (!overlaps.TryGetValue(previous, out var affected)) overlaps[previous] = affected = [];
                    affected.Add(unit);
                }
                _winners[key] = writer;
            }
            if (overlaps is not null)
                foreach (var (previous, affected) in overlaps)
                    report(previous, writer, source.BindingId, [.. affected]);
            _requests.Add((effect.Id, source));
        }

        internal ReplacementGrants? Resolve(EffectInstanceId owner)
        {
            if (_requests is null) return null;
            var granted = ImmutableArray.CreateBuilder<TextTarget>();
            var allowed = ImmutableDictionary.CreateBuilder<TextTarget, ReplacementSelection>();
            int count = 0;
            foreach (var request in _requests)
            {
                if (request.Owner != owner) continue;
                var source = request.Source;
                var won = source.DrawUnits.Where(unit => _winners![(source.BindingId, unit)].InstanceId == owner).ToHashSet();
                if (won.Count == 0) continue;
                count += won.Count;
                var remaining = new HashSet<DrawUnitId>(won);
                // 优先保留完整请求，部分交叠时按 Family → Base → 独立字簇选取不相交覆盖。
                // 也保留完整获权的子集，允许作者以更细粒度提交，提交时再次检查交叠和缺漏。
                foreach (var selection in _geometry!.Descendants(source))
                {
                    if (!selection.DrawUnits.All(won.Contains)) continue;
                    allowed[selection.Target] = selection;
                    if (!selection.DrawUnits.All(remaining.Contains)) continue;
                    granted.Add(selection.Target);
                    remaining.ExceptWith(selection.DrawUnits);
                }
                if (remaining.Count != 0)
                    throw new EffectOutputException("UnsupportedGlyphPartition", "部分接管后仍有无法独立捕获的共享整形单元。");
            }
            return count == 0 ? null : new(granted.ToImmutable(), allowed.ToImmutable(), count);
        }
    }
}
