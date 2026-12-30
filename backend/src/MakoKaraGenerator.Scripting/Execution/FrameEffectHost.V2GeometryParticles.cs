using System.Collections.Immutable;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Particles.V2;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed partial class FrameEffectHost
{
    private readonly record struct GeometryEmission(Point2 Local, TextClusterGeometrySample? Cluster);

    private void AddGeometryParticle(ActiveEffect active, ScheduledBirth row, CursorEmissionPlan plan,
        V2AnchorRequest query, RuntimeDiagnosticBuffer diagnostics, List<ParticleBirth> births,
        List<ParticleView> alive, Dictionary<ParticleIdentity, ImmutableArray<ParticleTrailSample>> trails, CancellationToken token)
    {
        using var timing = query.Budget.Measure();
        var owner = active.Pure!.ParticleOwner!;
        var source = plan.Source!;
        long now = query.Request.TimeUs;
        PreparedRenderFrame FrameAt(long timeUs)
        {
            query.Budget.Endpoint(row.Source, timeUs, now);
            return timeUs == now ? query.Request : V2AnchorFrame(active, timeUs, query, diagnostics, token);
        }

        var frame = source.IsGlyph || source.Target is not null ? FrameAt(row.BirthUs) : null;
        if (SampleGeometry(active, row, plan, frame, query) is not { } sample) return;
        bool localMotion = plan.Space != ParticleSpace.Canvas;
        var initial = sample.Cluster?.Geometry;
        Point2 origin = localMotion ? sample.Local : initial?.MapPoint(sample.Local) ?? sample.Local;
        var birth = ParticleKinematics.ResolveBirth(row, origin, owner);
        var offset = new Vector2(birth.BirthPosition.X - origin.X, birth.BirthPosition.Y - origin.Y);
        if (localMotion) birth = birth with { BirthPosition = initial!.MapPoint(birth.BirthPosition) };
        if (active.Definition.OverlayLayerOverride is { } layer) birth = birth with { Spec = birth.Spec with { Layer = layer } };
        births.Add(birth);
        if (row.DeathUs <= now) return;

        long lastUs = long.MaxValue;
        bool attached = plan.Attachment != Attachment.DetachAtBirth && sample.Cluster is not null;
        if (attached && active.Pure.Source.Indexes.Presentations.Get(row.Source.BindingId)?.HideTimeUs is { } hide)
        {
            long duration = _exitDurations.TryGetValue(row.Source.BindingId, out var exit) ? exit.Duration : 0;
            lastUs = hide - 1 + Math.Min(duration, long.MaxValue - hide);
            if (now > lastUs && !plan.HoldLastAnchor) return;
        }

        var view = ParticleKinematics.Evaluate(birth, now, owner);
        if (!localMotion && plan.Attachment == Attachment.DetachAtBirth)
        {
            alive.Add(view);
            trails.Add(row.Id, ParticleKinematics.GetTrail(birth, now, owner, query.Particles, token));
            return;
        }
        if (Position(now) is not { } current) return;
        alive.Add(view with { Position = current });
        trails.Add(row.Id, ParticleKinematics.GetTrail(birth, now, owner, query.Particles,
            timeUs => timeUs == now ? current : Position(timeUs) ??
                throw new EffectOutputException("ParticleAnchorUnavailable", "粒子拖尾在所属装载内缺少真实字簇映射。"), token));

        Point2? Position(long timeUs)
        {
            if (timeUs == row.BirthUs) return birth.BirthPosition;
            GeometrySample? mapping = initial;
            if (attached)
            {
                var target = sample.Cluster!.Target;
                var text = FrameAt(Math.Min(lastUs, timeUs));
                mapping = FindCluster(text, target)?.Geometry;
                if (mapping is null) return null;
            }
            long age = timeUs - row.BirthUs;
            var anchor = plan.Attachment == Attachment.FollowPath
                ? source.Curve!.Sample(age / (double)row.Spec.LifetimeUs).Position : sample.Local;
            if (!localMotion && mapping is not null) anchor = mapping.MapPoint(anchor);
            var result = Motion.Gravity(new(anchor.X + offset.X, anchor.Y + offset.Y), row.Spec.Velocity, row.Spec.Motion.Acceleration, age);
            return localMotion ? mapping!.MapPoint(result) : result;
        }
    }

    private static TextClusterGeometrySample? FindCluster(PreparedRenderFrame frame, TextClusterTarget target)
    {
        foreach (var family in frame.FinalGeometry)
            if (family.WithRuby.TokenId == target.TokenId && family.WithRuby.BindingId == target.BindingId)
                foreach (var cluster in family.Clusters)
                    if (cluster.Target == target) return cluster;
        return null;
    }

    // 这个独立随机子流只由结构出生身份派生。拒绝采样失败不会改变后续配额、散布或任何其它粒子。
    private GeometryEmission? SampleGeometry(ActiveEffect active, ScheduledBirth row, CursorEmissionPlan plan,
        PreparedRenderFrame? frame, V2AnchorRequest query)
    {
        var source = plan.Source!;
        string stream = ParticleIdentityEncoding.Stream(row.Id, row.Spec.SeedStreamKey) + "geometry";
        ulong index = ParticleIdentityEncoding.RandomIndex(row.Id);
        uint seed = active.Random.GetUInt32(stream, index);
        double Unit(ulong offset) => DeterministicRandom.Sample(seed, index, offset) / 4294967296d;
        if (!source.IsGlyph)
        {
            var target = source.Target is null ? null : FindCluster(frame!, source.Target);
            if (source.Target is not null && target is null) return null;
            var local = source.Curve is { } path
                ? path.Sample(plan.Attachment == Attachment.FollowPath ? 0 : Unit(0)).Position
                : source.SampleMesh(Unit(0), Unit(1), Unit(2));
            return new(local, target);
        }

        var cursor = (row.Source as ParticleSource.Cursor)?.Identity;
        var tokenId = source.Target?.TokenId ?? cursor?.TokenId;
        int candidates = 0;
        TextClusterGeometrySample? selected = null;
        foreach (var family in frame!.FinalGeometry)
        {
            if (family.WithRuby.BindingId != row.Source.BindingId || (tokenId is { } id
                ? family.WithRuby.TokenId != id : family.LineId != cursor!.LineId)) continue;
            foreach (var cluster in family.Clusters)
            {
                query.Budget.Check();
                if (source.Target is { } target ? cluster.Target != target : cluster.Target.RubyId is not null) continue;
                if (cluster.OwnerTokens.Any(owner => !active.Subscription!.OutputScope.TokenIds.Contains(owner))) continue;
                if (source.Kind == EmitterSourceKind.SweepInk)
                {
                    var sweep = SweepIndex.ClusterSample(cluster, family, Content, row.BirthUs);
                    if (!sweep.IsActive || sweep.InGap || sweep.Speed <= 0) continue;
                    if (Read(cluster) is not { } ink || sweep.Position.X < ink.Bounds.Left || sweep.Position.X > ink.Bounds.Right) continue;
                    long edges = ink.Contours.Sum(static contour => (long)contour.Segments.Length);
                    query.Particles.ReserveBytes(active.Pure!.ParticleOwner!, 256L + edges * 128, query.Request.TimeUs);
                    var spans = ink.GetInkSpans(sweep.Position.X);
                    double at = spans.Sum(static span => span.End.Y - span.Start.Y) * Unit(0);
                    foreach (var span in spans)
                    {
                        double length = span.End.Y - span.Start.Y;
                        if (at < length) return new(new(span.Start.X, span.Start.Y + at), cluster);
                        at -= length;
                    }
                    continue;
                }
                // 从同一演唱词元的基础字簇均匀取一个，不读取注音或无关装载的轮廓。
                candidates++;
                if (Unit(64UL + (ulong)candidates) * candidates < 1) selected = cluster;
            }
        }
        if (selected is null || Read(selected) is not { } outline) return null;
        if (source.Kind == EmitterSourceKind.GlyphOutline)
        {
            double at = Unit(0) * outline.TotalLength;
            foreach (var contour in outline.Contours)
            {
                if (at < contour.Length) return new(contour.SampleByLength(at).Position, selected);
                at -= contour.Length;
            }
            return null;
        }
        var bounds = outline.Bounds;
        for (ulong i = 0; i < 32; i++)
        {
            query.Budget.Check();
            var point = new Point2(bounds.Left + Unit(i * 2) * bounds.Width, bounds.Top + Unit(i * 2 + 1) * bounds.Height);
            if (outline.Contains(point)) return new(point, selected);
        }
        return null;

        // 采样出生时刻所有实例已合成的实际笔画。扫字位置和附着映射仍取固定排版。
        GlyphOutline? Read(TextClusterGeometrySample cluster) =>
            frame.GlyphFaces.TryGetValue(cluster.Target, out var face) ? face.Body.Outline(cluster) :
            cluster.FontShapeSource is { } resolve && frame.ClusterFonts.TryGetValue(cluster.Target, out var family)
                ? resolve(cluster.Target.UnitIndex, family).Outline
                : cluster.ShapeSource?.Invoke(cluster.Target.UnitIndex).Outline;
    }
}
