using System.Collections.Immutable;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Particles.V2;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed partial class FrameEffectHost
{
    private Dictionary<EffectInstanceId, int>? _definitionOrder;
    private ImmutableArray<PreparedOverlayOwner> _preparedOverlayOwners;

    private Dictionary<EffectInstanceId, int> DefinitionOrder
        => _definitionOrder ??= _definitions.Select((definition, index) => (definition.Id, index))
            .ToDictionary(static item => item.Id, static item => item.index);

    private ImmutableArray<PreparedOverlayOwner> PreparedOverlayOwners
        => _preparedOverlayOwners.IsDefault
            ? _preparedOverlayOwners = [.. _definitions.Select(static definition => new PreparedOverlayOwner(definition.Id, definition.RuntimeHash, definition.PackageIdentity))]
            : _preparedOverlayOwners;

    // Called once for the actual requested frame, never for legacy replay grids
    // or an anchor supplement. No particle result is filtered by current text visibility.
    private PreparedRenderFrame PreparePureVisualsCore(PreparedRenderFrame text, RuntimeDiagnosticBuffer diagnostics,
        VisualInputs visuals, CancellationToken token)
    {
        var pureOwners = _instances.Where(static item => item.Pure is not null).ToArray();
        if (pureOwners.Length == 0) return text;
        var replacements = visuals.Replacements;
        if (!replacements.HasRequests && pureOwners.All(static item => item.Pure!.Instance is not IPureVisualEffect
            && item.Pure.Prepared.Particles.IsEmpty))
            return PreparePureTextSnapshots(text, diagnostics, pureOwners, token);
        var exposure = _exposure.Value;
        var particleBudget = exposure?.Particles ?? V2Budgets.CreateParticleQuery();
        var transaction = _v2AnchorMemo.Begin();
        V2AnchorRequest query = new(text, transaction, particleBudget, exposure?.Budget(text, token) ?? V2Budgets.CreateAnchorQuery(token))
            { TextFrames = exposure?.Frames ?? [] };
        BirthWindow window = new(Math.Max(0, text.TimeUs - ParticleLimits.MaximumLifetimeUs), text.TimeUs);
        List<(ActiveEffect Active, ImmutableArray<ScheduledBirth> Births)> selected = [];
        // Prove all birth/alive limits before doing any final-text supplement.
        foreach (var active in pureOwners)
        {
            token.ThrowIfCancellationRequested(); var pure = active.Pure!;
            var births = pure.ParticleSchedule!.ReadBirths(window, particleBudget, token);
            int aliveCount = births.Count(item => item.DeathUs > text.TimeUs);
            particleBudget.ReserveAlive(pure.ParticleOwner!, aliveCount, text.TimeUs);
            particleBudget.ReserveBytes(pure.ParticleOwner!, 256L * births.Length + 96L * aliveCount, text.TimeUs);
            selected.Add((active, births));
        }
        List<PreparedV2ParticleSnapshot> snapshots = [];
        List<OverlayBatch> batches = [];
        List<PreparedTextReplacement>? completed = null;
        long drawCount = 0;
        foreach (var (active, rows) in selected)
        {
            var pure = active.Pure!; var owner = pure.ParticleOwner!;
            List<ParticleBirth> births = new(rows.Length);
            List<ParticleView> alive = [];
            Dictionary<ParticleIdentity, ImmutableArray<ParticleTrailSample>> trails = [];
            foreach (var row in rows)
            {
                token.ThrowIfCancellationRequested();
                if (row.Plan is { } geometryPlan)
                {
                    Invoke(active, "ResolveFinalAnchors", row.BirthUs, diagnostics, () =>
                        AddGeometryParticle(active, row, geometryPlan, query, diagnostics, births, alive, trails, token));
                    continue;
                }
                ParticleBirth? birth = null;
                Invoke(active, "ResolveFinalAnchors", row.BirthUs, diagnostics, () =>
                {
                    var anchor = ResolveV2Anchor(active, row, query, diagnostics, token);
                    birth = ParticleKinematics.ResolveBirth(row, anchor, owner);
                    if (active.Definition.OverlayLayerOverride is { } layer) birth = birth with { Spec = birth.Spec with { Layer = layer } };
                });
                var resolved = birth ?? throw new InvalidOperationException("最终出生解析没有返回固定记录。");
                births.Add(resolved);
                if (resolved.DeathUs <= text.TimeUs) continue;
                alive.Add(ParticleKinematics.Evaluate(resolved, text.TimeUs, owner));
                trails.Add(resolved.Id, ParticleKinematics.GetTrail(resolved, text.TimeUs, owner, particleBudget, token));
            }
            var snapshot = new PreparedV2ParticleSnapshot(active.Definition.Id, new(window, [.. births]), [.. alive],
                [.. alive.Select(item => new PreparedV2ParticleTrail(item.Id, trails[item.Id]))]);
            snapshots.Add(snapshot);
            Invoke(active, "EvaluateVisuals", text.TimeUs, diagnostics, () =>
            {
                // Each auto emitter owns exactly one reserved output id. Custom
                // particles remain in the view and produce no automatic batch.
                foreach (var emitter in alive.Where(static item => item.Rendering == ParticleRenderMode.Dots)
                    .GroupBy(static item => item.Id.EmitterId).OrderBy(static group => group.Key.Value, StringComparer.Ordinal))
                {
                    List<Dot> dots = [];
                    foreach (var particle in emitter)
                    {
                        token.ThrowIfCancellationRequested();
                        if (particle.SizePx == 0 || particle.Color.Alpha == 0) continue;
                        HashSet<Point2> drawn = [];
                        foreach (var sample in trails[particle.Id])
                            if (sample.TimeUs != text.TimeUs && drawn.Add(sample.Position)) AddDot(sample.Position, particle);
                        if (drawn.Add(particle.Position)) AddDot(particle.Position, particle);
                    }
                    AddBatch(new DotBatch(active.Definition.Id, new(emitter.Key.Value), emitter.First().Layer, [.. dots]), reserveItems: false);
                    void AddDot(Point2 position, ParticleView particle)
                    {
                        if (++drawCount > _visualBudget.DrawItemLimit) DrawLimit();
                        particleBudget.ReserveBytes(owner, 64, text.TimeUs);
                        dots.Add(new(position, particle.SizePx / 2, particle.Color));
                    }
                }
                var grants = replacements.Resolve(active.Definition.Id);
                if (pure.Instance is not IPureVisualEffect visual)
                {
                    if (grants is not null) throw new EffectOutputException("MissingReplacement", "获权实例没有晚期入口。");
                    return;
                }
                EvaluatePureVisualStage(active, visual, text.TimeUs, text.OutputMode, snapshot.Alive, snapshot.Births,
                    id => trails[id], bytes => particleBudget.ReserveBytes(owner, bytes, text.TimeUs),
                    () => FinalGeometryFor(active, text, visuals.For(active.Definition.Id, text.HierarchyScene)), original =>
                        AddBatch(active.Definition.OverlayLayerOverride is { } layer ? VisualOutput.OverrideLayer(original, layer) : original, reserveItems: true),
                    _visualBudget, pure.Source.HasCapability(CapabilityNames.GeometryHistory)
                        ? current => HistoryFor(active, current, query, diagnostics, token) : null,
                    grants, grants is null ? null : replacement =>
                    {
                        var scope = replacement.Selection;
                        drawCount = checked(drawCount + replacement.Mesh.Vertices.Length);
                        if (drawCount > _visualBudget.DrawItemLimit) DrawLimit();
                        (completed ??= []).Add(new(active.Definition.Id, active.Definition.RuntimeHash, active.Definition.PackageIdentity,
                            scope.Target, scope.BindingId, scope.DrawUnits, scope.Clusters,
                            replacement.Source.Parts, replacement.Source.Bounds, replacement.Mesh));
                    }, text.ClusterFonts, text.GlyphFaces, token);

                void AddBatch(OverlayBatch batch, bool reserveItems)
                {
                    if (batches.Any(item => item.InstanceId == batch.InstanceId && item.Id == batch.Id))
                        throw new EffectOutputException("DuplicateOverlayBatch", "自动发射和手工视觉输出存在同名批次。");
                    if (reserveItems)
                    {
                        drawCount = checked(drawCount + batch.ItemCount);
                        if (drawCount > _visualBudget.DrawItemLimit) DrawLimit();
                    }
                    // Auto dots charged each actual point before allocation; manual output
                    // charges its full structural cost in the writer before publication.
                    else particleBudget.ReserveBytes(owner, 256, text.TimeUs);
                    batches.Add(batch);
                }
                static void DrawLimit() => throw new EffectOutputException("VisualOutputBudgetExceeded", "全部实例的自动粒子和晚期图元超过固定绘制预算。");
            });
        }
        token.ThrowIfCancellationRequested();
        Invoke(pureOwners[^1], "ResolveFinalAnchors", text.TimeUs, diagnostics, () => query.Budget.Check());
        var order = DefinitionOrder;
        var result = text.WithV2ParticleSnapshots([.. snapshots], query.Budget.Statistics)
            .WithOverlaySnapshot([.. batches.OrderBy(batch => order[batch.InstanceId]).ThenBy(static batch => batch.Id.Value, StringComparer.Ordinal)],
                diagnostics.Snapshot(), _visualBudget,
                owners: PreparedOverlayOwners);
        if (completed is not null) result = result.WithReplacements([.. completed]);
        transaction.Commit(token); return result;
    }

    private PreparedRenderFrame PreparePureTextSnapshots(PreparedRenderFrame text, RuntimeDiagnosticBuffer diagnostics,
        ActiveEffect[] pureOwners, CancellationToken token)
    {
        // An empty declaration can never acquire births at a later request. Keep
        // every public owner/window and the same conservative empty-read charge,
        // without creating schedules' query temporaries or an unused anchor memo.
        var budget = V2Budgets.CreateParticleQuery();
        BirthWindow window = new(Math.Max(0, text.TimeUs - ParticleLimits.MaximumLifetimeUs), text.TimeUs);
        var snapshots = ImmutableArray.CreateBuilder<PreparedV2ParticleSnapshot>(pureOwners.Length);
        foreach (var active in pureOwners)
        {
            token.ThrowIfCancellationRequested();
            // CompiledParticleSchedule.Read charges this fixed upper bound even
            // for zero rows. This is budget accounting, not allocated storage.
            budget.ReserveBytes(active.Pure!.ParticleOwner!, 16_384, text.TimeUs);
            snapshots.Add(new(active.Definition.Id, new(window, []), [], []));
        }
        token.ThrowIfCancellationRequested();
        return text.WithV2ParticleSnapshots(snapshots.MoveToImmutable(), new(0, 0, 0, 0, 0))
            .WithOverlaySnapshot([], diagnostics.Snapshot(), _visualBudget,
                owners: PreparedOverlayOwners);
    }
}
