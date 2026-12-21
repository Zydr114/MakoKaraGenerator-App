using System.Collections.Immutable;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed partial class FrameEffectHost
{
    // 只记录本次主采样。锚点补算的调用次数由缓存决定，不能改变当前帧的事件流。
    private sealed class FrameConflicts(SceneFrame scene)
    {
        private readonly Dictionary<(TextTarget, TextState?, string), EffectConflictWriter> _latest = [];
        private readonly List<EffectConflictDiagnostic> _events = [];
        internal ImmutableArray<EffectConflictDiagnostic> Complete() => [.. _events];

        internal void Observe(CompiledFrameEffect owner, FrameOutput output)
        {
            foreach (var write in output.TextWrites)
            {
                switch (write)
                {
                    case TextWrite.Glow glow: Replace(glow, glow.State, nameof(TextWrite.Glow)); break;
                    case TextWrite.Shadow shadow: Replace(shadow, shadow.State, nameof(TextWrite.Shadow)); break;
                    case TextWrite.Wipe wipe: Replace(wipe, null, nameof(TextWrite.Wipe)); break;
                    case TextWrite.Warp warp: Replace(warp, null, nameof(TextWrite.Warp), "WarpOverride"); break;
                }
            }

            void Replace(TextWrite write, TextState? state, string property, string code = "PropertyOverride")
            {
                var key = (write.Target, state, property);
                EffectConflictWriter current = new(owner.Id, owner.RuntimeHash, owner.PackageIdentity, write, 1);
                if (_latest.TryGetValue(key, out var previous))
                    Report(code, state, property, previous, current);
                _latest[key] = current;
            }
        }

        private void Report(string code, TextState? state, string property, EffectConflictWriter previous, EffectConflictWriter current)
        {
            var target = current.Write.Target;
            (BindingId binding, ImmutableArray<DrawUnitId> units) = target switch
            {
                TextTarget.Family family => (family.Value.BindingId,
                    scene.TokenGeometries.First(item => item.WithRuby == family.Value).FamilyGeometry.DrawUnits),
                TextTarget.Base basic => (basic.Value.BindingId,
                    scene.TokenGeometries.First(item => item.BaseOnly == basic.Value).BaseGeometry.DrawUnits),
                TextTarget.Cluster cluster => (cluster.Value.BindingId, [cluster.Value.DrawUnitId]),
                TextTarget.Mark mark => (mark.Value.BindingId,
                    scene.MarkGeometries.First(item => item.Target == mark.Value).Geometry.DrawUnits),
                _ => throw new InvalidOperationException("未知的文字覆盖作用域。"),
            };
            _events.Add(new(code, "ComposeOutputs", scene.TimeUs, binding, units, target, state, property, previous, current));
        }
    }
}
