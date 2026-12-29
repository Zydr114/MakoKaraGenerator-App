using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    // 每个绘制对象对应一次实际装载。字幕仅在需要文字效果时分解为行，否则以整块输出。
    internal sealed class SceneDrawItem
    {
        internal SceneElementFrame Node { get; }
        internal string NodeId => Node.Id;
        internal SceneMatrix WorldMatrix => Line?.Geometry?.WorldMatrix ?? Mark?.Geometry.WorldMatrix ?? Node.WorldMatrix;
        internal SceneLineSample? Line { get; }
        internal SceneTextMarkSample? Mark { get; }
        internal ScheduledTextBlock? Block { get; }
        internal SceneDrawItem(SceneElementFrame node, SceneLineSample line) => (Node, Line) = (node, line);
        internal SceneDrawItem(SceneElementFrame node, SceneTextMarkSample mark) => (Node, Mark) = (node, mark);
        internal SceneDrawItem(SceneElementFrame node, ScheduledTextBlock block) => (Node, Block) = (node, block);

        internal Fx.ImageEffectTarget Target => Line is { } line
            ? new Fx.ImageEffectTarget.Line(new(new(line.Frame.Line!.Id), new(line.BindingId!)))
            : Mark is { } mark
                ? new Fx.ImageEffectTarget.Mark(new(new(mark.NodeId), new(mark.CueId), new(mark.Geometry.BindingId!)))
                : new Fx.ImageEffectTarget.Group(new(new(NodeId)));
    }
    // Each part capture selects from the same immutable scene tree.
    private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<SceneFrame, CaptureSceneIndex> CaptureIndices = new();
    private sealed class CaptureSceneIndex
    {
        internal readonly SceneDrawItem[] Items;
        internal readonly Dictionary<string, SceneElementFrame> Nodes;
        internal CaptureSceneIndex(SceneFrame frame, PreparedRenderFrame? prepared = null)
        {
            Nodes = frame.Elements.ToDictionary(item => item.Id, StringComparer.Ordinal);
            Items = OrderScenePlanes(DrawItems(frame, Nodes).ToArray(), prepared);
        }
    }

    private static IEnumerable<SceneDrawItem> DrawItems(SceneFrame frame, Dictionary<string, SceneElementFrame> nodes)
    {
        // 行效果不能改变字幕的叠层次序。普通字幕与行展示同时存在时，按原节点顺序合并，
        // 保留同一块内各行装载（含退场副本）的顺序。
        Dictionary<string, List<SceneLineSample>>? projected = null;
        foreach (var line in frame.Lines)
        {
            if (frame.TextBlocks.IsEmpty || line.Caption is not { } caption)
            {
                yield return new(nodes[line.ElementId], line);
                continue;
            }
            projected ??= new(StringComparer.Ordinal);
            if (!projected.TryGetValue(caption.Block.NodeId, out var rows)) projected.Add(caption.Block.NodeId, rows = []);
            rows.Add(line);
        }
        if (projected is null)
        {
            foreach (var block in frame.TextBlocks) yield return new(nodes[block.NodeId], block);
            yield break;
        }
        var blocks = frame.TextBlocks.ToDictionary(block => block.NodeId, StringComparer.Ordinal);
        foreach (var node in frame.Elements)
        {
            if (blocks.TryGetValue(node.Id, out var block)) yield return new(node, block);
            else if (projected.TryGetValue(node.Id, out var rows))
                foreach (var row in rows) yield return new(nodes[row.ElementId], row);
        }
    }

    private void DrawSceneTextObject(SKCanvas canvas, RenderRequest request, SceneDrawItem item, CapturePaint? paint,
        ImageSurfaceBudgetFrame resources, BlockMaterialContext? blockMaterials = null)
    {
        if (item.Line is { } line) DrawSceneLine(canvas, request, request.Project.Composition, line, paint, resources);
        else if (item.Block is not null) DrawTextBlock(canvas, request, item, paint, resources, blockMaterials);
    }

    /// <summary>使用生产固定字形／最终变换捕获真实目标；源数据只读，返回图像由调用方释放。</summary>
    /// <remarks>框为显式 Canvas 逻辑框；Coverage 不包含外观或入场 alpha。产物和显式 SaveLayer 接入固定会话／可共享帧账。</remarks>
    public SkiaGraphSurface CaptureSceneTarget(RenderRequest request, SceneCaptureTarget target, SceneCaptureRecipe recipe,
        GraphInputSource source, GraphRect bounds, GraphExecutionBudget budget, ImageSurfaceBudgetFrame? surfaceBudget = null)
        => CaptureSceneTargetCore(request, target, recipe, source, bounds, budget, surfaceBudget, false);

    private SkiaGraphSurface CaptureSceneTargetCore(RenderRequest request, SceneCaptureTarget target, SceneCaptureRecipe recipe,
        GraphInputSource source, GraphRect bounds, GraphExecutionBudget budget, ImageSurfaceBudgetFrame? surfaceBudget, bool materialOperation)
    {
        ArgumentNullException.ThrowIfNull(request); ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(recipe); ArgumentNullException.ThrowIfNull(budget);
        ObjectDisposedException.ThrowIf(_disposed, this); request.CancellationToken.ThrowIfCancellationRequested();
        ValidateRequestOnce(request); ValidateNativeOnce(request.PreparedFrame);
        if (!SceneCaptureChannels.IsSupported(source) || !Enum.IsDefined(recipe.Region))
            throw new PreparedFrameException("UnsupportedCaptureChannel", "捕获来源或目标区域无效；背景和包图片由独立生产器提供。");
        recipe = BoundCaptureRecipe(target, recipe);
        var frame = request.PreparedFrame?.HierarchyScene ?? _geometry.GetSceneFrame(request.Project, request.TimeUs, request.LayoutLineId);
        var selected = SelectCaptureItems(frame, target, recipe, request.PreparedFrame);
        if (source == GraphInputSource.TargetColor) RejectRawMaterialColor(request, target, selected);
        if (source == GraphInputSource.TargetColor && request.PreparedFrame is { GroupOpacities.IsEmpty: false } prepared)
        {
            string? scope = target switch { SceneCaptureTarget.Group group => group.Target.NodeId.Value,
                SceneCaptureTarget.Line => selected[0].NodeId, _ => null };
            if (scope is not null && prepared.GroupOpacities.Any(opacity =>
                opacity.Opacity.Target.NodeId.Value == scope || recipe.IncludeDescendantGroups && IsDescendant(opacity.Opacity.Target.NodeId.Value)))
                throw new PreparedFrameException("GroupOpacityCapturePending", "组最终颜色捕获须读取隔离产物；原始捕获不能忽略已写入的组透明度。");
            bool IsDescendant(string id)
            {
                HashSet<string> seen = new(StringComparer.Ordinal); string? current = id;
                while (current is not null && seen.Add(current))
                {
                    var node = frame.Elements.Single(item => item.Id == current);
                    if (current == scope || node.SourceNodeId == scope) return true;
                    current = node.ParentId;
                }
                return false;
            }
        }
        foreach (var item in selected)
            _ = CaptureMatrix(item.WorldMatrix);
        return RasterSceneSurface(request, bounds, budget,
            source == GraphInputSource.TargetColor ? ShaderSurfaceKind.Color : ShaderSurfaceKind.Coverage,
            surfaceBudget, "CaptureSceneTarget", (canvas, resources, pixelBytes) =>
            {
                var paint = new CapturePaint(source, recipe, CaptureTokenId(target), resources, pixelBytes, MaterialOperation: materialOperation);
                foreach (var item in selected)
                {
                    request.CancellationToken.ThrowIfCancellationRequested();
                    DrawSceneTextObject(canvas, request, item, paint, resources);
                }
            });
    }
    private static ImmutableArray<SceneDrawItem> SelectCaptureItems(SceneFrame frame, SceneCaptureTarget target, SceneCaptureRecipe recipe,
        PreparedRenderFrame? prepared = null)
    {
        var index = SceneIndex(frame, prepared);
        var items = index.Items; var nodes = index.Nodes;
        bool Inside(string id, string ancestor)
        {
            HashSet<string> seen = new(StringComparer.Ordinal); string? current = id;
            while (current is not null)
            {
                if (!seen.Add(current)) throw new PreparedFrameException("InvalidCaptureTree", "捕获运行父树含环。");
                if (current == ancestor) return true;
                if (!nodes.TryGetValue(current, out var node)) return false;
                if (node.SourceNodeId == ancestor) return true;
                current = node.ParentId;
            }
            return false;
        }
        if (target is SceneCaptureTarget.Line { Target: { } line } && line.LineId.IsValid && line.BindingId.IsValid)
        {
            var item = items.SingleOrDefault(item => item.Line?.Frame.Line?.Id == line.LineId.Value && item.Line.BindingId == line.BindingId.Value)
                ?? throw Missing();
            if (!recipe.IncludeDescendantGroups) return [item];
            return [.. items.Where(candidate => candidate == item || recipe.IncludeDescendantGroups && Inside(candidate.NodeId, item.NodeId))];
        }
        if (target is SceneCaptureTarget.Token { Target: { } token } && token.TokenId.IsValid && token.BindingId.IsValid)
        {
            var geometry = frame.TokenGeometries.SingleOrDefault(item => item.WithRuby == token) ?? throw Missing();
            if (!geometry.BaseGeometry.CanTransformIndependently)
                throw new PreparedFrameException(geometry.BaseGeometry.DiagnosticCode ?? "UnsupportedGlyphPartition", "元素共享字簇，不能独立捕获。");
            return [items.Single(item => item.Line?.BindingId == token.BindingId.Value)];
        }
        if (target is SceneCaptureTarget.Base { Target: { } basic } && basic.TokenId.IsValid && basic.BindingId.IsValid)
        {
            var geometry = frame.TokenGeometries.SingleOrDefault(item => item.BaseOnly == basic) ?? throw Missing();
            if (!geometry.BaseGeometry.CanTransformIndependently)
                throw new PreparedFrameException(geometry.BaseGeometry.DiagnosticCode ?? "UnsupportedGlyphPartition", "共享字簇不能独立捕获基础字。")
                    { TextTarget = new Scripting.V2.TextTarget.Base(basic) };
            return [items.Single(item => item.Line?.BindingId == basic.BindingId.Value)];
        }
        if (target is SceneCaptureTarget.Mark { Target: { } mark } && mark.NodeId.IsValid && mark.CueId.IsValid && mark.BindingId.IsValid)
            return [items.SingleOrDefault(item => item.Mark?.NodeId == mark.NodeId.Value && item.Mark.CueId == mark.CueId.Value
                && item.Mark.Geometry.BindingId == mark.BindingId.Value) ?? throw Missing()];
        if (target is SceneCaptureTarget.Group { Target: { } group } && group.NodeId.IsValid
            && frame.Elements.Any(item => item.Id == group.NodeId.Value && item.Kind == SceneElementKind.Group))
            return [.. items.Where(item => recipe.IncludeDescendantGroups ? Inside(item.NodeId, group.NodeId.Value)
                : item.Block is not null ? item.NodeId == group.NodeId.Value
                : item.Node.ParentId is { } parent
                    && (parent == group.NodeId.Value || nodes.GetValueOrDefault(parent)?.SourceNodeId == group.NodeId.Value))];
        throw Missing();
        static PreparedFrameException Missing() => new("CaptureTargetUnavailable", "捕获目标不是本帧真实装载；不从旧 Binding／Cue 或任意 ID 猜测。");
    }
    private static SceneCaptureRecipe BoundCaptureRecipe(SceneCaptureTarget target, SceneCaptureRecipe recipe)
        => target is SceneCaptureTarget.Base ? recipe with { IncludeRuby = false, IncludeDescendantGroups = false } : recipe;
    private static string? CaptureTokenId(SceneCaptureTarget target) => target switch
    { SceneCaptureTarget.Token token => token.Target.TokenId.Value, SceneCaptureTarget.Base basic => basic.Target.TokenId.Value, _ => null };
    private static SKMatrix CaptureMatrix(SceneMatrix matrix)
    {
        var result = new SKMatrix((float)matrix.A, (float)matrix.C, (float)matrix.Tx, (float)matrix.B, (float)matrix.D, (float)matrix.Ty, 0, 0, 1);
        if (!float.IsFinite(result.ScaleX) || !float.IsFinite(result.ScaleY) || !float.IsFinite(result.SkewX) || !float.IsFinite(result.SkewY)
            || !float.IsFinite(result.TransX) || !float.IsFinite(result.TransY) || !result.TryInvert(out var inverse)
            || !float.IsFinite(inverse.ScaleX) || !float.IsFinite(inverse.ScaleY) || !float.IsFinite(inverse.SkewX) || !float.IsFinite(inverse.SkewY)
            || !float.IsFinite(inverse.TransX) || !float.IsFinite(inverse.TransY))
            throw new PreparedFrameException("UnsupportedNativeCoordinates", "捕获矩阵不能作为有限可逆 float32 执行。");
        return result;
    }
    private static float CapturePadding(LyricStyle lineStyle, LyricStyleOverride overlay, CapturePaint? capture)
    {
        if (capture is null || capture.Source == GraphInputSource.TargetColor) return ElementPadding(lineStyle, overlay);
        return Math.Max(MaxOverStates(lineStyle, Extent), MaxOverStates(ResolveElementStyle(lineStyle, overlay), Extent));
        // 先取单态再套捕获：捕获只改未唱一侧的装饰访问器。
        float Extent(LyricStyle state)
        {
            var style = capture.Style(state);
            // S 为累计描边宽度（P3 设计 §10.6 第 1 条），单层时就是原宽度。
            double stroke = style.Unsung.Strokes is { IsEnabled: true } strokes ? strokes.TotalWidthPx : 0;
            double shadow = style.Shadow is { IsEnabled: true } spec
                ? Math.Max(Math.Abs((double)spec.OffsetXPx), Math.Abs((double)spec.OffsetYPx)) + 3 * (double)spec.BlurRadiusPx + spec.SpreadPx : 0;
            double total = stroke + shadow + 2;
            if (!float.IsFinite((float)total)) throw new PreparedFrameException("UnsupportedNativeStyleValues", "捕获装饰外扩超出后端范围，不能夹值。");
            return (float)total;
        }
    }
}
