using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

/// <summary>本帧一次平面变换或组相机写入，保留诊断归属。</summary>
public sealed record PreparedProjectionBinding(EffectInstanceId InstanceId, string ArtifactHash,
    EffectPackageIdentity? PackageIdentity, TextWrite Write);

public sealed partial class PreparedRenderFrame
{
    /// <summary>按工程与实例调用顺序保留的投影写入。</summary>
    public ImmutableArray<PreparedProjectionBinding> Projections { get; private init; } = [];
    /// <summary>真实行或标记装载的最近相机组。未指定相机时属于默认正交域。</summary>
    public ImmutableDictionary<BindingId, GroupTarget> CameraDomains { get; private init; } = ImmutableDictionary<BindingId, GroupTarget>.Empty;

    /// <summary>在已闭合的 2D 几何之后执行各层平面变换，最后仅作一次相机投影。</summary>
    public PreparedRenderFrame WithProjections(ImmutableArray<PreparedProjectionBinding> writes)
    {
        if (writes.IsDefault || !Projections.IsEmpty || writes.Length > 256)
            throw new PreparedFrameException("InvalidProjection", "投影需要一次性提交完整的有限写入。");
        if (writes.IsEmpty) return this;
        TextTarget? owner = null;
        try { return Compose(); }
        catch (EffectOutputException error) { throw new PreparedFrameException(error.Code, error.Message) { TextTarget = owner }; }
        catch (ArgumentException error) { throw new PreparedFrameException("InvalidTransform3D", error.Message) { TextTarget = owner }; }

        PreparedRenderFrame Compose()
        {
            var transforms = new Dictionary<TextTarget, Transform3D>();
            var cameras = new Dictionary<GroupTarget, Camera25D>();
            var pending = new HashSet<TextTarget>();
            foreach (var binding in writes)
            {
                if (binding is null || !binding.InstanceId.IsValid || string.IsNullOrWhiteSpace(binding.ArtifactHash)
                    || binding.Write is not (TextWrite.Transform3D or TextWrite.Camera))
                    throw new PreparedFrameException("InvalidProjection", "投影写入需要完整的实例身份与目标。");
                owner = binding.Write.Target;
                pending.Add(owner);
                if (binding.Write is TextWrite.Camera { Target: TextTarget.Group group } camera)
                    cameras[group.Value] = camera.Value;
                else if (binding.Write is TextWrite.Transform3D transform)
                    transforms[owner] = transform.Value.Compose(transforms.GetValueOrDefault(owner, Transform3D.Identity));
            }
            var center = new Point2(Snapshot.Composition.CanvasWidth * .5, Snapshot.Composition.CanvasHeight * .5);
            var budget = new TextGeometryProjectionBudget();
            var domains = ImmutableDictionary.CreateBuilder<BindingId, GroupTarget>();
            var elements = HierarchyScene.Elements.ToDictionary(item => item.Id, StringComparer.Ordinal);
            var groups = HierarchyScene.GroupGeometries.ToDictionary(item => item.Target.NodeId.Value, StringComparer.Ordinal);
            foreach (var group in groups.Values) pending.Remove(new TextTarget.Group(group.Target));
            var scenes = HierarchyScene.Lines.ToDictionary(item => item.BindingId!, StringComparer.Ordinal);
            var chains = new Dictionary<BindingId, (Transform3D Matrix, Camera25D Camera, Affine2 World)>();
            var lines = FinalLineGeometry.Select(line =>
            {
                var binding = line.Target.BindingId;
                var (parent, camera) = Parents(scenes[binding.Value].ElementId, binding);
                var world = line.BaseGeometry.BaseWorldMatrix;
                var transform = Append(parent, new TextTarget.Line(line.Target), world);
                chains.Add(binding, (transform, camera, world));
                return line with { BaseGeometry = Apply(line.BaseGeometry, transform, camera, world) };
            }).ToArray();
            var tokens = FinalGeometry.Select(ProjectToken).ToImmutableArray();
            var byBinding = tokens.ToLookup(token => token.WithRuby.BindingId);
            for (int i = 0; i < lines.Length; i++)
            {
                var line = lines[i];
                var families = byBinding[line.Target.BindingId].ToArray();
                if (!families.Any(t => t.Clusters.Any(c => c.Geometry.Mapping?.Plane is not null))) continue;
                lines[i] = line with { BaseGeometry = line.BaseGeometry with
                    { MappedInkVertices = [.. families.SelectMany(t => t.BaseGeometry.WorldInkCorners)] } };
            }
            var markWorld = HierarchyScene.MarkGeometries.ToDictionary(m => m.Target, m => m.Geometry.BaseWorldMatrix);
            var marks = FinalMarkGeometry.Select(mark =>
            {
                var (parent, camera) = Parents(mark.Target.NodeId.Value, mark.Target.BindingId);
                var world = markWorld[mark.Target];
                var matrix = Append(parent, new TextTarget.Mark(mark.Target), world, mark.Geometry);
                return mark with { Geometry = Apply(mark.Geometry, matrix, camera, world) };
            }).ToImmutableArray();
            if (pending.Count > 0) throw new PreparedFrameException("InvalidProjectionTarget", "投影目标不属于本帧真实装载。")
                { TextTarget = pending.First() };
            return new(this, OverlayBatches, DiagnosticSnapshot, VisualBudget)
            {
                Projections = writes, CameraDomains = domains.ToImmutable(), FinalGeometry = tokens,
                FinalLineGeometry = [.. lines], FinalMarkGeometry = marks,
                FinalGroupGeometry = GroupInkProjection.Create(HierarchyScene, tokens, marks),
                Playback = PlaybackProjection.Create(Snapshot, HierarchyScene, tokens),
            };

            (Transform3D Matrix, Camera25D Camera) Parents(string id, BindingId binding)
            {
                Transform3D matrix = Transform3D.Identity;
                Camera25D camera = Camera25D.Orthographic();
                HashSet<string> visited = new(StringComparer.Ordinal);
                while (elements.TryGetValue(id, out var element))
                {
                    if (!visited.Add(id)) throw new PreparedFrameException("InvalidProjectionTarget", "组父树不能循环。");
                    if (groups.TryGetValue(element.SourceNodeId ?? id, out var group))
                    {
                        if (cameras.TryGetValue(group.Target, out var next) && domains.TryAdd(binding, group.Target)) camera = next;
                        matrix = Append(Transform3D.Identity, new TextTarget.Group(group.Target), group.BaseWorldMatrix).Compose(matrix);
                    }
                    if (element.ParentId is null) break;
                    id = element.ParentId;
                }
                return (matrix, camera);
            }

            Transform3D Append(Transform3D parent, TextTarget target, Affine2 world, GeometrySample? geometry = null)
            {
                if (!transforms.TryGetValue(target, out var local)) return parent;
                owner = target;
                pending.Remove(target);
                if (local == Transform3D.Identity) return parent;
                if (geometry is { CanTransformIndependently: false })
                    throw new EffectOutputException(geometry.DiagnosticCode ?? "UnsupportedGlyphPartition", "共享字簇不能独立投影。");
                return parent.Compose(local.InWorld(world));
            }

            GeometrySample Apply(GeometrySample geometry, Transform3D matrix, Camera25D camera, Affine2 world, bool requireMapping = false)
            {
                var plane = new Plane25D(matrix, camera, center);
                bool unchanged = matrix == Transform3D.Identity && plane.MinZ <= 0 && plane.MaxZ >= 0;
                if (unchanged && !requireMapping) return geometry;
                var mapping = geometry.Mapping;
                if (mapping is null)
                {
                    if (!world.TryInverse(out var inverse)) throw new EffectOutputException("InvalidTransform3D", "层级矩阵不可逆。");
                    var local = inverse.Compose(geometry.BaseWorldMatrix);
                    var outer = new TextGeometryMapping.Affine(world);
                    mapping = local == Affine2.Identity ? new([outer]) : new([new TextGeometryMapping.Affine(local), outer]);
                }
                if (unchanged) return geometry with { Mapping = mapping };
                var projected = new TextGeometryMapping(mapping, plane);
                _ = projected.MapRectangle(geometry.AdvanceBounds, budget);
                return geometry with { Mapping = projected, MappedInkVertices = geometry.InkBounds is { } ink
                    ? projected.MapRectangle(ink, budget) : [] };
            }

            TokenGeometrySample ProjectToken(TokenGeometrySample token)
            {
                var (line, camera, world) = chains[token.WithRuby.BindingId];
                var family = Append(line, new TextTarget.Family(token.WithRuby), world, token.FamilyGeometry);
                var basic = Append(family, new TextTarget.Base(token.BaseOnly), world, token.BaseGeometry);
                bool affected = family != Transform3D.Identity || basic != Transform3D.Identity
                    || token.Clusters.Any(c => transforms.ContainsKey(new TextTarget.Cluster(c.Target)))
                    || camera.Fov != 0 && new Plane25D(Transform3D.Identity, camera, center).Project(center).IsClipped;
                if (!affected) return token;
                var clusters = token.Clusters.Select(cluster =>
                {
                    var matrix = Append(cluster.Target.RubyId is null ? basic : family, new TextTarget.Cluster(cluster.Target), world, cluster.Geometry);
                    return cluster.WithGeometry(Apply(cluster.Geometry, matrix, camera, world, true));
                }).ToImmutableArray();
                var baseGeometry = Apply(token.BaseGeometry, basic, camera, world);
                if (!clusters.IsEmpty) baseGeometry = baseGeometry with { MappedInkVertices =
                    [.. clusters.Where(c => c.Target.RubyId is null).SelectMany(c => c.Geometry.WorldInkCorners)] };
                var ruby = token.Ruby.Select(item => item with
                {
                    Geometry = Apply(item.Geometry, family, camera, world) with { MappedInkVertices =
                        [.. clusters.Where(c => c.Target.RubyId == item.RubyId).SelectMany(c => c.Geometry.WorldInkCorners)] },
                }).ToImmutableArray();
                return token with
                {
                    BaseGeometry = baseGeometry, Clusters = clusters, Ruby = ruby,
                    FamilyGeometry = Apply(token.FamilyGeometry, family, camera, world) with
                        { MappedInkVertices = [.. baseGeometry.WorldInkCorners, .. ruby.SelectMany(r => r.Geometry.WorldInkCorners)] },
                };
            }
        }
    }
}
