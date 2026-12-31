using System.Collections.Immutable;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed partial class FrameEffectHost
{
    private sealed class MaterialUniformScopes
    {
        private sealed record Pending(long Order, ActiveEffect Owner, TextWrite.MaterialUniform Write);
        private long _sequence;
        private readonly Dictionary<(TextTarget Target, MaterialSlot Slot), Dictionary<(MaterialHandle Handle, string Node, string Name), Pending>> _scopes = [];

        internal void Observe(ActiveEffect active, TextWrite write, GraphBindingBudget budget,
            FrameConflicts? conflicts, CancellationToken token)
        {
            var definition = active.Definition;
            string target = write.Target switch { TextTarget.Family => "tokenFamily", TextTarget.Mark => "textMark", TextTarget.Base => "baseToken",
                TextTarget.Cluster => "cluster",
                _ => throw new EffectOutputException("MaterialUniformTargetPending", "此材质目标的生产调度尚未接通。") };
            if (definition.PackageDeclaration is not { } declaration || !declaration.Outputs.Any(item => item.Kind == "StyleModulation" && item.Target == target))
                throw new EffectOutputException("UndeclaredPackageOutput", "材质写入须声明真实 StyleModulation 目标：" + target);
            BaseMaterialAction(write.Target, () =>
            {
                budget.ChargeMaterial(write, token);
                switch (write)
                {
                    case TextWrite.Fill fill:
                        Replacement(fill.Target, fill.State == TextState.Unsung ? MaterialSlot.UnsungFill : MaterialSlot.SungFill, fill.Material); break;
                    case TextWrite.Strokes strokes:
                        for (int i = 0; i < AppearanceView.MaxStrokes; i++)
                        {
                            var slot = StrokeSlots.At(strokes.State == TextState.Sung, i);
                            if (i < strokes.Layers.Length) Replacement(strokes.Target, slot, strokes.Layers[i].Material);
                            else Reset(strokes.Target, slot);
                        }
                        break;
                    case TextWrite.MaterialUniform uniform:
                        if (uniform.Target is not (TextTarget.Family or TextTarget.Base or TextTarget.Mark))
                            throw new EffectOutputException("MaterialUniformTargetPending", "uniform 只支持真实字族、基础字或标记。");
                        if (!definition.GrantedCapabilities.Contains(V2.CapabilityNames.MaterialUniform, StringComparer.Ordinal))
                            throw new EffectOutputException("UndeclaredCapability", "包未声明 material.uniform。");
                        ValidateMaterialExport(definition, uniform.Material, uniform.Slot, null);
                        var key = (uniform.Target, uniform.Slot);
                        if (!_scopes.TryGetValue(key, out var scope)) _scopes.Add(key, scope = []);
                        var identity = (uniform.Material, uniform.NodeId, uniform.Name);
                        if (scope.TryGetValue(identity, out var old))
                            conflicts?.UniformReplaced(old.Owner.Definition, old.Write, definition, uniform);
                        scope[identity] = new(++_sequence, active, uniform);
                        break;
                    default: throw new EffectOutputException("InvalidMaterialWrite", "未知材质事务写入。");
                }
                void Replacement(TextTarget replacementTarget, MaterialSlot slot, MaterialValue material)
                {
                    if (material is MaterialValue.PackageMaterial package)
                    {
                        ValidateMaterialExport(definition, package.Handle, slot, package.Parameters);
                    }
                    Reset(replacementTarget, slot);
                }
            });

            void Reset(TextTarget target, MaterialSlot slot)
            {
                if (!_scopes.Remove((target, slot), out var removed) || conflicts is null) return;
                foreach (var old in removed.Values.OrderBy(item => item.Order))
                    conflicts.UniformReplaced(old.Owner.Definition, old.Write, definition, write);
            }
        }

        internal void Complete(Dictionary<TokenFamilyTarget, StyleUpdate> styles, Dictionary<TextMarkTarget, StyleUpdate> marks,
            Dictionary<BaseTokenTarget, StyleUpdate> bases, Dictionary<(BaseTokenTarget, MaterialSlot), ActiveEffect> baseMaterialOwners,
            BaselineStyles baseline, Dictionary<TokenFamilyTarget, ActiveEffect> styleOwners, Dictionary<TextMarkTarget, ActiveEffect> markOwners,
            Dictionary<(ImageEffectTarget, PreparedMaterialSlot), PreparedMaterialBinding> materials, long timeUs,
            RuntimeDiagnosticBuffer diagnostics, CancellationToken token)
        {
            // Resolve parent uniforms first, then Base leaf scopes against the final parent material.
            foreach (var (key, scope) in _scopes.OrderBy(pair => pair.Key.Target is TextTarget.Base ? 1 : 0))
            {
                // Replace 已经清空该槽的旧覆盖。剩余写入只改 uniform，不改变材质身份或其他槽。
                // 每个槽只解析一次最终安装值，按实写顺序逐条验证，再由末次写入者发布完整结果。
                var edits = ImmutableArray.CreateBuilder<MaterialEdit.Uniform>(scope.Count);
                StyleUpdate? update = null;
                MaterialValue? installed = null;
                foreach (var pending in scope.Values.OrderBy(item => item.Order))
                {
                    token.ThrowIfCancellationRequested(); var active = pending.Owner; var write = pending.Write;
                    Invoke(active, "ComposeOutputs", timeUs, diagnostics, () => BaseMaterialAction(key.Target, () =>
                    {
                        if (update is null)
                        {
                            StyleView source;
                            if (key.Target is TextTarget.Family family)
                            {
                                update = styles.GetValueOrDefault(family.Value) ?? new(); source = baseline.Get(family.Value);
                            }
                            else if (key.Target is TextTarget.Base basic)
                            {
                                var familyTarget = new TokenFamilyTarget(basic.Value.TokenId, basic.Value.BindingId);
                                source = baseline.Get(familyTarget);
                                if (styles.TryGetValue(familyTarget, out var parent)) source = parent.ApplyMaterials(source);
                                update = bases.GetValueOrDefault(basic.Value) ?? new();
                            }
                            else if (key.Target is TextTarget.Mark mark)
                            {
                                update = marks.GetValueOrDefault(mark.Value) ?? new(); source = baseline.Get(mark.Value);
                            }
                            else throw new EffectOutputException("MaterialUniformTargetPending", "此 uniform 目标未接通。");
                            installed = update.ApplyMaterials(source).Material(key.Slot);
                        }
                        if (installed is not MaterialValue.PackageMaterial material || material.Handle != write.Material)
                            throw new EffectOutputException("MaterialUniformIdentityMismatch", "最终安装材质与本作用域存活 uniform 的固定身份不匹配。");
                        var export = ValidateMaterialExport(active.Definition, material.Handle, key.Slot, material.Parameters);
                        MaterialUniformValidation.Validate(active.Definition.PackageDefinition!.ImageGraphs[export.GraphPath].Plan, write.NodeId, write.Name, write.Value);
                        installed = material.WithUniform(write.NodeId, write.Name, write.Value);
                        edits.Add(new(key.Slot, write.Material, write.NodeId, write.Name, write.Value));
                        if (edits.Count != scope.Count) return;
                        var final = update.AppendUniforms(edits.MoveToImmutable());
                        if (key.Target is TextTarget.Family tokenTarget)
                        {
                            styles[tokenTarget.Value] = final;
                            styleOwners[tokenTarget.Value] = active;
                            TrackMaterial(new ImageEffectTarget.Token(tokenTarget.Value), key.Slot, installed, active, materials);
                        }
                        else if (key.Target is TextTarget.Mark markTarget)
                        {
                            marks[markTarget.Value] = final;
                            markOwners[markTarget.Value] = active;
                            TrackMaterial(new ImageEffectTarget.Mark(markTarget.Value), key.Slot, installed, active, materials);
                        }
                        else if (key.Target is TextTarget.Base basicTarget)
                        {
                            bases[basicTarget.Value] = final;
                            baseMaterialOwners[(basicTarget.Value, key.Slot)] = active;
                        }
                    }));
                }
            }
        }
    }
}
