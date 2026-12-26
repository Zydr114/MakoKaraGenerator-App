using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

/// <summary>文字网格与变形链上的最后写入来源；null 仅关闭旧网格。</summary>
public sealed record PreparedTextWarpBinding(EffectInstanceId InstanceId, string ArtifactHash,
    EffectPackageIdentity? PackageIdentity, TextTarget Target, GridWarp? Value)
{
    /// <summary>按工程实例和实例内调用顺序追加的目标变形。</summary>
    public ImmutableArray<TextGeometryMapping.Deformer> Deformers { get; init; } = [];
    /// <summary>即使旧网格被清空，后续变形仍独立生效。</summary>
    public bool HasMapping => Value is not null || !Deformers.IsEmpty;
}

public sealed partial class PreparedRenderFrame
{
    /// <summary>按目标保留最后网格及来源；原始全部写入已在宿主成功事务中累计计账。</summary>
    public ImmutableArray<PreparedTextWarpBinding> TextWarps { get; private init; } = [];

    /// <summary>在完整文字输出之后从原层级场景建立统一映射，不从最终矩阵反推局部顺序。</summary>
    public PreparedRenderFrame WithTextWarps(ImmutableArray<PreparedTextWarpBinding> warps)
    {
        if (warps.IsDefault) throw new PreparedFrameException("InvalidPreparedWarp", "网格输出不能为 default。");
        if (warps.IsEmpty && TextWarps.IsEmpty) return this;
        Dictionary<TextTarget, PreparedTextWarpBinding> values = [];
        foreach (var binding in warps)
        {
            if (binding is null || !binding.InstanceId.IsValid || string.IsNullOrWhiteSpace(binding.ArtifactHash)
                || binding.Target is not (TextTarget.Family or TextTarget.Base or TextTarget.Cluster or TextTarget.Mark)
                || binding.Deformers.IsDefault || binding.Deformers.Any(static d => d is null)
                || !values.TryAdd(binding.Target, binding))
                throw new PreparedFrameException("InvalidPreparedWarp", "网格需要唯一真实目标与完整作者来源。");
            _ = WarpGeometry(binding.Target);
        }
        if (values.Values.All(static binding => !binding.HasMapping))
            return new(this, OverlayBatches, DiagnosticSnapshot, VisualBudget) { TextWarps = warps };
        var budget = new TextGeometryProjectionBudget();
        var sourceStyles = LoadedSourceStyles;
        var markStyles = StaticStyleProjection.MarkStyles(Snapshot, HierarchyScene);
        var final = HierarchyScene.TokenGeometries.Select(ProjectToken).ToImmutableArray();
        var marks = HierarchyScene.MarkGeometries.Select(mark =>
        {
            TextTarget target = new TextTarget.Mark(mark.Target);
            if (!values.TryGetValue(target, out var binding) || !binding.HasMapping) return FinalMarkGeometry.Single(item => item.Target == mark.Target);
            var matrix = MarkTransforms.FirstOrDefault(item => item.Target == mark.Target)?.LocalMatrix ?? Affine2.Identity;
            var mapping = Mapping([(target, matrix)], mark.Geometry.BaseWorldMatrix);
            return mark with { Geometry = Project(mark.Geometry, mapping, target,
                _markStyles.GetValueOrDefault(mark.Target, markStyles[mark.Target.NodeId])) };
        }).ToImmutableArray();
        var lines = FinalLineGeometry.Select(line =>
        {
            var tokens = final.Where(token => token.WithRuby.BindingId == line.Target.BindingId).ToArray();
            if (!tokens.Any(token => token.Clusters.Any(cluster => cluster.Geometry.Mapping is not null))) return line;
            return line with { BaseGeometry = line.BaseGeometry with
                { MappedInkVertices = [.. tokens.SelectMany(static token => token.BaseGeometry.WorldInkCorners)] } };
        }).ToImmutableArray();
        var playback = PlaybackProjection.Create(Snapshot, HierarchyScene, final);
        return new(this, OverlayBatches, DiagnosticSnapshot, VisualBudget)
        {
            TextWarps = warps, FinalGeometry = final, FinalMarkGeometry = marks, FinalLineGeometry = lines,
            FinalGroupGeometry = GroupInkProjection.Create(HierarchyScene, final, marks), Playback = playback,
        };

        TokenGeometrySample ProjectToken(TokenGeometrySample token)
        {
            TextTarget family = new TextTarget.Family(token.WithRuby), basic = new TextTarget.Base(token.BaseOnly);
            bool affected = values.Any(pair => pair.Value.HasMapping && Belongs(pair.Key, token));
            if (!affected) return FinalGeometry.Single(item => item.WithRuby == token.WithRuby);
            var fa = TokenTransforms.FirstOrDefault(item => item.Target == token.WithRuby)?.LocalMatrix ?? Affine2.Identity;
            var ba = BaseTransforms.FirstOrDefault(item => item.Target == token.BaseOnly)?.LocalMatrix ?? Affine2.Identity;
            var familyStyle = _styles.GetValueOrDefault(token.WithRuby, sourceStyles[token.WithRuby]);
            var baseStyle = BaseDrawingStyles.GetValueOrDefault(token.BaseOnly, familyStyle);
            var baseMapping = Mapping([(basic, ba), (family, fa)], token.BaseGeometry.BaseWorldMatrix);
            var familyMapping = Mapping([(family, fa)], token.BaseGeometry.BaseWorldMatrix);
            var clusters = token.Clusters.Select(cluster =>
            {
                TextTarget target = new TextTarget.Cluster(cluster.Target);
                var ca = ClusterTransforms.FirstOrDefault(item => item.Target == cluster.Target)?.LocalMatrix ?? Affine2.Identity;
                var mapping = cluster.Target.RubyId is null
                    ? Mapping([(target, ca), (basic, ba), (family, fa)], cluster.Geometry.BaseWorldMatrix)
                    : Mapping([(target, ca), (family, fa)], cluster.Geometry.BaseWorldMatrix);
                // 注音的装饰按注音比例缩放（P3 设计 §7.2、§10.6 第 1 条），与实际绘制一致。
                var scale = cluster.Target.RubyId is { } rubyId ? RubyScale(familyStyle, cluster.Target.BindingId, rubyId) : 1d;
                return cluster.WithGeometry(Project(cluster.Geometry, mapping, target,
                    cluster.Target.RubyId is null ? baseStyle : familyStyle.ScaleDecorations(scale), scale: scale));
            }).ToImmutableArray();
            var baseGeometry = Project(token.BaseGeometry, baseMapping, basic, baseStyle, validateInk: false);
            baseGeometry = baseGeometry with { MappedInkVertices = [.. clusters.Where(static cluster => cluster.Target.RubyId is null)
                .SelectMany(static cluster => cluster.Geometry.WorldInkCorners)] };
            var ruby = token.Ruby.Select(item => item with
            {
                Geometry = Project(item.Geometry, familyMapping, family, familyStyle, validateInk: false) with
                { MappedInkVertices = [.. clusters.Where(cluster => cluster.Target.RubyId == item.RubyId).SelectMany(static cluster => cluster.Geometry.WorldInkCorners)] },
            }).ToImmutableArray();
            var familyGeometry = token.FamilyGeometry with { Mapping = familyMapping,
                MappedInkVertices = [.. baseGeometry.WorldInkCorners, .. ruby.SelectMany(static item => item.Geometry.WorldInkCorners)] };
            return token with { BaseGeometry = baseGeometry, FamilyGeometry = familyGeometry, Ruby = ruby, Clusters = clusters };
        }

        double RubyScale(LyricStyle style, BindingId bindingId, RubyId rubyId) => HierarchyScene.Lines
            .FirstOrDefault(line => line.BindingId == bindingId.Value)?.Frame.Line?.RubyAnnotations
            .FirstOrDefault(annotation => annotation.Id == rubyId.Value) is { } annotation
                ? style.Ruby.ResolveScale(annotation) : 1d;

        TextGeometryMapping Mapping((TextTarget Target, Affine2 Matrix)[] levels, Affine2 world)
        {
            var steps = ImmutableArray.CreateBuilder<TextGeometryMapping.Step>();
            foreach (var (target, matrix) in levels)
            {
                if (values.TryGetValue(target, out var binding))
                {
                    if (binding.Value is { } warp) steps.Add(new TextGeometryMapping.Grid(warp));
                    steps.AddRange(binding.Deformers);
                }
                if (matrix != Affine2.Identity) steps.Add(new TextGeometryMapping.Affine(matrix));
            }
            // Keep the outer step even when identity: the pixel path borrows the
            // already installed hierarchy canvas and omits precisely this step.
            steps.Add(new TextGeometryMapping.Affine(world));
            try { return new(steps.ToImmutable()); }
            catch (EffectOutputException error)
            {
                throw new PreparedFrameException(error.Code, error.Message) { TextTarget = LastWarpTarget(levels[0].Target) };
            }
        }

        GeometrySample Project(GeometrySample source, TextGeometryMapping mapping, TextTarget target, LyricStyle style, bool validateInk = true, double scale = 1d)
        {
            try
            {
                _ = mapping.MapRectangle(source.AdvanceBounds, budget);
                _ = mapping.MapPoint(source.Baseline);
                ImmutableArray<Point2> ink = [];
                if (validateInk && source.InkBounds is { } bounds)
                {
                    ink = mapping.MapRectangle(bounds, budget);
                    _ = mapping.MapRectangle(WarpDecoratedBounds(bounds, style, target, scale), budget);
                }
                return source with { Mapping = mapping, MappedInkVertices = ink };
            }
            catch (EffectOutputException error)
            {
                throw new PreparedFrameException(error.Code, error.Message) { TextTarget = LastWarpTarget(target) };
            }
        }

        TextTarget LastWarpTarget(TextTarget target)
        {
            if (values.TryGetValue(target, out var own) && own.HasMapping) return target;
            TokenFamilyTarget? token = target switch { TextTarget.Base basic => new(basic.Value.TokenId, basic.Value.BindingId),
                TextTarget.Cluster cluster => new(cluster.Value.TokenId, cluster.Value.BindingId), TextTarget.Family family => family.Value, _ => null };
            if (token is not null)
            {
                TextTarget basic = new TextTarget.Base(new(token.TokenId, token.BindingId));
                if (target is not TextTarget.Cluster { Value.RubyId: not null } && values.TryGetValue(basic, out var basis) && basis.HasMapping) return basic;
                TextTarget family = new TextTarget.Family(token);
                if (values.TryGetValue(family, out var parent) && parent.HasMapping) return family;
            }
            return target;
        }
    }

    /// <summary>取得原层级场景中真实目标的固定几何；不接受伪造装载、Ruby 或绘制单元。</summary>
    public GeometrySample WarpGeometry(TextTarget target) => target switch
    {
        TextTarget.Family family => HierarchyScene.TokenGeometries.SingleOrDefault(item => item.WithRuby == family.Value)?.FamilyGeometry,
        TextTarget.Base basic => HierarchyScene.TokenGeometries.SingleOrDefault(item => item.BaseOnly == basic.Value)?.BaseGeometry,
        TextTarget.Cluster cluster => HierarchyScene.TokenGeometries.SelectMany(static item => item.Clusters)
            .FirstOrDefault(item => item.Target == cluster.Value)?.Geometry,
        TextTarget.Mark mark => HierarchyScene.MarkGeometries.SingleOrDefault(item => item.Target == mark.Value)?.Geometry,
        _ => null,
    } ?? throw new PreparedFrameException("InvalidWarpTarget", "网格目标不属于当前真实文字装载。") { TextTarget = target };

    private static bool Belongs(TextTarget target, TokenGeometrySample token) => target switch
    {
        TextTarget.Family family => family.Value == token.WithRuby,
        TextTarget.Base basic => basic.Value == token.BaseOnly,
        TextTarget.Cluster cluster => token.Clusters.Any(item => item.Target == cluster.Value),
        _ => false,
    };

    /// <summary>网格必须容纳的保守装饰框；透明采样 gutter 不计入作者定义域；两态装饰不同时取较大者。</summary>
    public static Rect2 WarpDecoratedBounds(Rect2 ink, LyricStyle style)
    {
        ArgumentNullException.ThrowIfNull(style);
        var sung = style.ForState(true);
        double extent = ReferenceEquals(sung, style) ? DecorationExtent(style) : Math.Max(DecorationExtent(style), DecorationExtent(sung));
        return new(ink.Left - extent, ink.Top - extent, ink.Right + extent, ink.Bottom + extent);
    }

    /// <summary>同时纳入当前装载和态的有效临时光与阴影。注音只继承字族并按其实际比例缩放。</summary>
    public Rect2 WarpDecoratedBounds(Rect2 ink, LyricStyle style, TextTarget target, double scale = 1d)
    {
        if (target is TextTarget.Cluster cluster)
            target = cluster.Value.RubyId is null ? new TextTarget.Base(new(cluster.Value.TokenId, cluster.Value.BindingId))
                : new TextTarget.Family(new(cluster.Value.TokenId, cluster.Value.BindingId));
        double extent = Math.Max(
            DecorationExtent(style, scale * TransientDecorationExtent(target, TextState.Unsung)),
            DecorationExtent(style.ForState(true), scale * TransientDecorationExtent(target, TextState.Sung)));
        return new(ink.Left - extent, ink.Top - extent, ink.Right + extent, ink.Bottom + extent);
    }

    /// <summary>累计描边宽度 S 加阴影与辉光中较大者：两者都以整体轮廓为来源（D-P3-9，P3 设计 §10.6）。</summary>
    private static double DecorationExtent(LyricStyle style, double transient = 0)
    {
        double stroke = style.Unsung.Strokes is { IsEnabled: true } strokes ? strokes.TotalWidthPx : 0;
        double shadow = style.Shadow is { IsEnabled: true } shade
            ? Math.Max(Math.Abs(shade.OffsetXPx), Math.Abs(shade.OffsetYPx)) + shade.SpreadPx + 3d * shade.BlurRadiusPx : 0;
        double glow = style.Glow is { IsEnabled: true } halo ? halo.SpreadPx + 3d * halo.BlurRadiusPx : 0;
        return stroke + Math.Max(transient, Math.Max(shadow, glow));
    }
}
