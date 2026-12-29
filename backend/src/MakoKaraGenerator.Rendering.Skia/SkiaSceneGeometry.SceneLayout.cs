using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    private SceneLineSample[] ArrangeStaticRows(ProjectSnapshot snapshot,
        SceneFrame frame, Composition composition)
    {
        var result = frame.Lines.ToArray();
        var groups = result.Select((entry, index) => (entry, index)).Where(item =>
            item.entry.RichText is null && item.entry.AnimationPolicy == LyricBranchAnimationPolicy.Static)
            .GroupBy(item => item.entry.ContainerId);
        foreach (var group in groups)
        {
            var rows = group.ToArray();
            if (rows.Length == 1 && rows[0].entry.Presentation.SafeArea == NormalizedSafeArea.Full) continue;
            var branch = rows[0].entry.Presentation;
            if (!branch.SafeArea.IsValid) continue;
            var measured = rows.Select(row => MeasureSceneGeometry(snapshot, frame, row.entry with { LocalTransform = null }, composition).Geometry).ToArray();
            if (measured.Any(geometry => geometry is null)) continue;
            double width = rows[0].entry.ParentReferenceWidth, height = rows[0].entry.ParentReferenceHeight;
            double top = branch.SafeArea.Top * height, bottom = branch.SafeArea.Bottom * height;
            var paddings = rows.Select(row => SceneDecorationPadding(snapshot, row.entry)).ToArray();
            var heights = measured.Select((geometry, i) =>
            {
                var corners = geometry!.Corners();
                return corners.Max(point => point.Y) - corners.Min(point => point.Y)
                    + paddings[i] * 2 * geometry.Scale;
            }).ToArray();
            bool custom = rows[0].entry.Branch.Role == LyricBranchRole.Custom;
            var gaps = new double[rows.Length];
            for (int i = 0; i < rows.Length - 1; i++)
                gaps[i] = custom ? Math.Max(6d, Math.Round(Math.Min(FontSize(i), FontSize(i + 1)) * .25d)) : 6d;
            double FontSize(int index) => LineBaseStyle(snapshot.LyricStyle, rows[index].entry).FontSizePx;
            double total = heights.Sum() + gaps.Sum();
            double fit = Math.Min(1, (bottom - top) / total);
            double anchorY = (branch.DefaultPlacement?.Position.Y ?? (branch.SafeArea.Top + branch.SafeArea.Bottom) / 2) * height;
            double start = (custom ? branch.DefaultPlacement?.Anchor : null) switch
            {
                ScenePlacementAnchor.TopLeft or ScenePlacementAnchor.TopCenter => anchorY,
                ScenePlacementAnchor.BottomRight => anchorY - total * fit,
                _ => anchorY - total * fit / 2,
            };
            double cursor = Math.Clamp(start, top, Math.Max(top, bottom - total * fit));
            for (int i = 0; i < rows.Length; i++)
            {
                var geometry = measured[i]!;
                double rowCenter = cursor + heights[i] * fit / 2;
                var corners = geometry.Corners();
                double centerX = (corners.Max(point => point.X) + corners.Min(point => point.X)) / 2;
                double halfWidth = (corners.Max(point => point.X) - corners.Min(point => point.X)) * fit / 2
                    + paddings[i] * geometry.Scale * fit;
                double left = branch.SafeArea.Left * width, right = branch.SafeArea.Right * width;
                double targetX = halfWidth * 2 >= right - left ? (left + right) / 2 : Math.Clamp(centerX, left + halfWidth, right - halfWidth);
                double centerOffset = (corners.Max(point => point.Y) + corners.Min(point => point.Y)) / 2 - geometry.Pivot.Y;
                ScenePlacement placement = geometry.Placement with
                {
                    Position = new((targetX - (centerX - geometry.Pivot.X) * fit) / width,
                        (rowCenter - centerOffset * fit) / height),
                    Scale = geometry.Placement.Scale * fit,
                };
                result[rows[i].index] = rows[i].entry with { Placement = placement };
                cursor += (heights[i] + gaps[i]) * fit;
            }
        }
        return result;
    }

    // 行基础样式只由工程样式、分支覆盖与不可变行对象决定；源行与预设投影行（按解析器复用）逐帧是同一对象，
    // 按行对象记忆并以引用核对另两项输入，测量、布局与绘制各处不再重复逐层合并与校验。
    private sealed class LineBaseStyleMemo(LyricStyle style, LyricStyleOverride? branchOverride, LyricStyle result)
    {
        internal LyricStyle Style { get; } = style;
        internal LyricStyleOverride? BranchOverride { get; } = branchOverride;
        internal LyricStyle Result { get; } = result;
    }
    private static readonly ConditionalWeakTable<TextLineContent, LineBaseStyleMemo> LineBaseStyles = new();

    internal static LyricStyle LineBaseStyle(LyricStyle style, SceneLineSample scene)
    {
        var line = scene.Content;
        if (line.Resolution is { } resolved) return resolved.Style;
        var branch = scene.Branch;
        if (LineBaseStyles.TryGetValue(line, out var memo) && ReferenceEquals(memo.Style, style)
            && ReferenceEquals(memo.BranchOverride, branch.StyleOverride)) return memo.Result;
        var result = LyricStyleResolver.Resolve(style, lineOverride: line.StyleOverride, branchOverride: branch.StyleOverride).Style;
        LineBaseStyles.AddOrUpdate(line, new(style, branch.StyleOverride, result));
        return result;
    }

    private static double SceneDecorationPadding(ProjectSnapshot snapshot, SceneLineSample scene)
    {
        var style = LineBaseStyle(snapshot.LyricStyle, scene);
        return scene.Content.Tokens.Select(token => token.StyleOverride is { } overlay ? LayoutElementPadding(style, overlay) : LayoutDecorationExtent(style))
            .Prepend(LayoutDecorationExtent(style)).Max();
    }
}
