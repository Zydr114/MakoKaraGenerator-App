namespace MakoKaraGenerator.Core.Projects;

/// <summary>后端无关的容器固定参考几何。</summary>
/// <param name="Width">局部参考宽度。</param>
/// <param name="Height">局部参考高度。</param>
/// <param name="WorldMatrix">父子组合矩阵。</param>
/// <param name="Pivot">画布中的固定枢轴。</param>
public sealed record SceneTreeGeometry(double Width, double Height, SceneMatrix WorldMatrix, CanvasPoint Pivot);

/// <summary>编辑与渲染共用的纯容器几何，不依赖源文本测量。</summary>
public static class SceneTreeGeometryResolver
{
    /// <summary>递归计算全部节点；父引用与循环失效时显式失败。</summary>
    public static IReadOnlyDictionary<string, SceneTreeGeometry> Resolve(IEnumerable<SceneContainerDefinition> nodes, double canvasWidth, double canvasHeight,
        IReadOnlyDictionary<string, SceneTreeGeometry>? parentReferences = null)
    {
        var definitions = nodes.ToDictionary(node => node.Id, StringComparer.Ordinal);
        // 按工程顺序排列参考框。每个父组只计算一次，避免逐子项重扫同级节点。
        var children = definitions.Values.Any(node => node.Layout?.Stack is not null)
            ? definitions.Values.Where(node => node.ParentId is not null).ToLookup(node => node.ParentId!, StringComparer.Ordinal)
            : null;
        Dictionary<string, CanvasPoint>? stackPivots = children is null ? null : new(StringComparer.Ordinal);
        Dictionary<string, SceneTreeGeometry> result = new(StringComparer.Ordinal);
        HashSet<string> visiting = new(StringComparer.Ordinal);
        SceneTreeGeometry Visit(string id)
        {
            if (result.TryGetValue(id, out var known)) return known;
            if (!visiting.Add(id)) throw new InvalidOperationException("容器父子关系存在循环：" + id);
            if (!definitions.TryGetValue(id, out var node)) throw new InvalidOperationException("父容器不存在：" + id);
            var parent = parentReferences?.TryGetValue(id, out var reference) == true ? reference
                : node.ParentId is null ? new SceneTreeGeometry(canvasWidth, canvasHeight, SceneMatrix.Identity, new(0, 0)) : Visit(node.ParentId);
            double width = parent.Width * node.ReferenceRect.WidthRatio, height = parent.Height * node.ReferenceRect.HeightRatio;
            var placement = node.Placement;
            var anchor = SceneMatrix.Anchor(placement.Anchor, width, height);
            var pivot = stackPivots is not null && stackPivots.TryGetValue(id, out var arranged) ? arranged
                : new CanvasPoint(placement.Position.X * parent.Width, placement.Position.Y * parent.Height);
            var matrix = parent.WorldMatrix * SceneMatrix.Translate(pivot.X, pivot.Y)
                * SceneMatrix.RotateScale(placement.RotationDegrees, placement.Scale) * SceneMatrix.Translate(-anchor.X, -anchor.Y);
            var geometry = new SceneTreeGeometry(width, height, matrix, parent.WorldMatrix.Map(pivot));
            if (node.Layout?.Stack is { } stack)
                Arrange(stack, geometry, children![id], stackPivots!);
            visiting.Remove(id); result.Add(id, geometry); return geometry;
        }
        foreach (string id in definitions.Keys) Visit(id);
        return result;
    }

    // 采用旋转、缩放后的参考框在父空间中的外接矩形，占位不随时间、歌词或文本变化。
    // 子项自己的枢轴映射回对应位置。切换为普通组时仍可恢复保存的自由位置。
    private static void Arrange(StackLayoutSpec stack, SceneTreeGeometry parent,
        IEnumerable<SceneContainerDefinition> children, Dictionary<string, CanvasPoint> pivots)
    {
        bool vertical = stack.Direction == StackDirection.Vertical;
        double main = vertical ? parent.Height : parent.Width;
        double cross = vertical ? parent.Width : parent.Height;
        var items = children.Select(child =>
        {
            double width = parent.Width * child.ReferenceRect.WidthRatio;
            double height = parent.Height * child.ReferenceRect.HeightRatio;
            var transform = SceneMatrix.RotateScale(child.Placement.RotationDegrees, child.Placement.Scale);
            double extentX = Math.Abs(transform.A) * width + Math.Abs(transform.C) * height;
            double extentY = Math.Abs(transform.B) * width + Math.Abs(transform.D) * height;
            var anchor = SceneMatrix.Anchor(child.Placement.Anchor, width, height);
            var offset = transform.Map(new(anchor.X - width / 2, anchor.Y - height / 2));
            return (child.Id, Main: vertical ? extentY : extentX, Cross: vertical ? extentX : extentY, Offset: offset);
        }).ToArray();
        double total = items.Sum(child => child.Main) + stack.GapPx * Math.Max(0, items.Length - 1);
        double cursor = Align(stack.MainAlign, main - total);
        foreach (var item in items)
        {
            double u = cursor + item.Main / 2;
            double v = Align(stack.CrossAlign, cross - item.Cross) + item.Cross / 2;
            pivots.Add(item.Id, new((vertical ? v : u) + item.Offset.X, (vertical ? u : v) + item.Offset.Y));
            cursor += item.Main + stack.GapPx;
        }

        double Align(StackAlignment align, double remaining) => align switch
        {
            StackAlignment.Start => stack.PaddingPx,
            StackAlignment.End => remaining - stack.PaddingPx,
            _ => remaining / 2,
        };
    }
}
