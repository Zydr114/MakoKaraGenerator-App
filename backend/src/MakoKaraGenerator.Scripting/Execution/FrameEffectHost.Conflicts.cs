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

        internal void ObserveTypography(ProjectSnapshot snapshot, ImmutableArray<CompiledFrameEffect> owners,
            IReadOnlyDictionary<string, TokenTypographyRule[]> competing)
        {
            var lines = scene.Lines.ToDictionary(line => new BindingId(line.BindingId!));
            foreach (var sample in scene.TokenGeometries)
            {
                var token = sample.BaseOnly;
                if (!competing.TryGetValue(token.TokenId.Value, out var rules) ||
                    !lines.TryGetValue(token.BindingId, out var line)) continue;
                var path = line.ExitReplica?.SourceNodePath ?? PresetSceneStyleProjection.NodePath(snapshot, line.ElementId, scene);
                TokenTypographyRule? family = null, size = null;
                foreach (var rule in rules)
                {
                    if (!rule.Applies(line.DisplayClipId, path)) continue;
                    if (rule.FamilyName is not null) Record(ref family, rule, nameof(ClusterTypography.FontFamilyName));
                    if (rule.SizePx is not null) Record(ref size, rule, nameof(ClusterTypography.FontSizePx));
                }

                void Record(ref TokenTypographyRule? latest, TokenTypographyRule current, string property)
                {
                    if (latest is { } previous)
                    {
                        var target = new TextTarget.Base(token);
                        EffectConflictWriter Declaration(TokenTypographyRule rule) => Writer(owners[rule.OwnerIndex],
                            new TextWrite.TypographyDeclaration(target, rule.FamilyName, rule.SizePx));
                        _events.Add(new("PropertyOverride", "ConfigureTypography", scene.TimeUs, token.BindingId,
                            sample.BaseGeometry.DrawUnits, target, null, property, Declaration(previous), Declaration(current)));
                    }
                    latest = current;
                }
            }
        }

        internal void Observe(CompiledFrameEffect owner, TextWrite write)
        {
            switch (write)
            {
                case TextWrite.Glow glow: Replace(glow.State, nameof(TextWrite.Glow)); break;
                case TextWrite.Shadow shadow: Replace(shadow.State, nameof(TextWrite.Shadow)); break;
                case TextWrite.Wipe: Replace(null, nameof(TextWrite.Wipe)); break;
                case TextWrite.Glyph: Replace(null, nameof(TextWrite.Glyph)); break;
                case TextWrite.FontFamily: Replace(null, nameof(TextWrite.FontFamily)); break;
                case TextWrite.Camera: Replace(null, nameof(TextWrite.Camera), "CameraOverride"); break;
                case TextWrite.Warp: Replace(null, nameof(TextWrite.Warp), "WarpOverride"); break;
                case TextWrite.Fill fill: Replace(fill.State, nameof(TextWrite.Fill)); break;
                case TextWrite.Strokes strokes: Replace(strokes.State, nameof(TextWrite.Strokes)); break;
            }

            void Replace(TextState? state, string property, string code = "PropertyOverride")
            {
                var key = (write.Target, state, property);
                var current = Writer(owner, write);
                if (_latest.TryGetValue(key, out var previous))
                {
                    if (HasPackage(previous.Write) || HasPackage(write)) code = "MaterialOverride";
                    Report(code, state, property, previous, current);
                }
                _latest[key] = current;
            }

            static bool HasPackage(TextWrite value) => value is TextWrite.Fill { Material: MaterialValue.PackageMaterial }
                || value is TextWrite.Strokes strokes && strokes.Layers.Any(layer => layer.Material is MaterialValue.PackageMaterial);
        }

        internal void Replacement(EffectConflictWriter previous, EffectConflictWriter current, BindingId binding,
            ImmutableArray<DrawUnitId> units)
            => _events.Add(new("ReplacementConflict", "ComposeOutputs", scene.TimeUs, binding, units, current.Write.Target,
                null, nameof(TextWrite.Replacement), previous, current));

        internal void UniformReplaced(CompiledFrameEffect previous, TextWrite.MaterialUniform uniform,
            CompiledFrameEffect owner, TextWrite replacement)
            => Report("MaterialOverride", StrokeSlots.Sung(uniform.Slot) ? TextState.Sung : TextState.Unsung,
                nameof(TextWrite.MaterialUniform), Writer(previous, uniform), Writer(owner, replacement));

        private static EffectConflictWriter Writer(CompiledFrameEffect owner, TextWrite write)
            => new(owner.Id, owner.RuntimeHash, owner.PackageIdentity, write, 1);

        private void Report(string code, TextState? state, string property, EffectConflictWriter previous, EffectConflictWriter current)
        {
            var target = current.Write.Target;
            (BindingId binding, ImmutableArray<DrawUnitId> units) = target switch
            {
                // 相机属于组，没有唯一文字装载。Target 保留真实组身份。
                TextTarget.Group => (default, ImmutableArray<DrawUnitId>.Empty),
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
