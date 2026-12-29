using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    private SceneLineSample MeasureSceneGeometry(ProjectSnapshot snapshot, SceneFrame frame, SceneLineSample scene,
        Composition composition, bool includeWorld = false)
    {
        if (scene.RichText is { } text) return MeasureRichText(scene, text);
        var line = scene.Content;
        if (string.IsNullOrEmpty(line.Text)) return scene;
        var style = LineBaseStyle(snapshot.LyricStyle, scene);
        var layout = GetLineLayout(scene, style);
        var shaped = layout.Shaped;
        var baseInk = shaped.InkBounds ?? new(0, -style.FontSizePx * .85f, shaped.Width, style.FontSizePx * .15f);
        var groupInk = GroupInk(shaped.InkBounds, layout.Ruby) ?? baseInk;
        var spec = scene.LeadIn?.Style;
        var appearance = scene.LeadIn?.ResolvedStyle;
        LyricPresentationDefinition? tree = null;
        if (spec is null && scene.CueId is { } id && line.Lyric is { } lyric)
        {
            tree = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics);
            if (tree.FindProgram(scene.Branch.Id) is { } program
                && program.LeadIns.FirstOrDefault(c => c.Enabled && c.Id == id) is { } cue)
            {
                spec = cue.ResolveStyle(program);
                appearance = LeadInStyleResolver.ResolveForLine(snapshot, lyric, program, cue, scene, frame);
            }
        }

        var local = spec is null ? null : MeasureLeadIn(spec, appearance!, style, baseInk, groupInk);
        bool inline = spec?.Placement.Position == LeadInPosition.InlinePrefix;
        var ink = inline && local is not null ? new TextInkBounds(
            Math.Min(groupInk.Left, (float)local.GroupLeft), Math.Min(groupInk.Top, (float)local.GroupTop),
            Math.Max(groupInk.Right, (float)local.GroupRight), Math.Max(groupInk.Bottom, (float)local.GroupBottom)) : groupInk;
        var presentation = scene.Presentation ?? throw new InvalidOperationException("缺少文字行布局。");
        var safe = presentation.SafeArea;
        double maxWidth = Math.Min(presentation.MaxWidthRatio, safe.Right - safe.Left);
        LineRenderGeometry Build(ScenePlacement? placement) =>
            BuildGeometry(line.Id, style, shaped, composition, placement, ink, maxWidth, scene, includeWorld);
        var geometry = Build(scene.Placement);
        if (local is null) return scene with { Geometry = geometry };

        if (includeWorld && !inline && safe.IsValid)
        {
            tree ??= snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics);
            var resolvedNodes = SceneTreeGeometryResolver.Resolve(tree.Nodes, composition.CanvasWidth, composition.CanvasHeight);
            var container = resolvedNodes.TryGetValue(scene.ContainerId, out var resolvedContainer)
                ? resolvedContainer
                : new SceneTreeGeometry(composition.CanvasWidth, composition.CanvasHeight, SceneMatrix.Identity, new(0, 0));
            var top = RectCorners(local, geometry.OriginX, geometry.BaselineY).Min(p => container.WorldMatrix.Unmap(geometry.Transform(p)).Y);
            double shift = safe.Top * container.Height - top;
            if (shift > 0)
            {
                var start = scene.ParentMatrix.Unmap(container.WorldMatrix.Map(new(0, 0)));
                var end = scene.ParentMatrix.Unmap(container.WorldMatrix.Map(new(0, shift)));
                var placement = scene.Placement ?? LinePlacementEditor.ResolveDefault(style);
                double refW = scene.ParentReferenceWidth > 0 ? scene.ParentReferenceWidth : composition.CanvasWidth;
                double refH = scene.ParentReferenceHeight > 0 ? scene.ParentReferenceHeight : composition.CanvasHeight;
                geometry = Build(placement with { Position = new(placement.Position.X + (end.X - start.X) / refW,
                    placement.Position.Y + (end.Y - start.Y) / refH) });
            }
        }
        var measured = Offset(local, geometry.OriginX, geometry.BaselineY);
        if (inline && spec!.Appearance.Mode == LeadInAppearanceMode.Auto)
            measured = measured with { SharedHorizontalGradientLeft = Math.Min(measured.GroupLeft, geometry.EffectiveBaseTopLeft.X),
                SharedHorizontalGradientRight = Math.Max(measured.GroupRight, geometry.EffectiveBaseBottomRight.X) };
        return scene with { Geometry = geometry, LeadIn = scene.LeadIn is { } lead ? lead with { Geometry = measured } : null };
    }

    private LeadInGeometry MeasureLeadIn(LeadInStyleSpec spec, LyricStyle appearance, LyricStyle style,
        TextInkBounds baseInk, TextInkBounds groupInk)
    {
        var shape = spec.Shape;
        var placement = spec.Placement;
        bool inline = placement.Position == LeadInPosition.InlinePrefix;
        double size = shape.SizeMode == LeadInSizeMode.FixedPx ? shape.FixedSizePx : style.FontSizePx * shape.SizeRatio;
        double stroke = appearance.MaxStrokeWidthPx;
        double gap = placement.GapMode == LeadInSizeMode.FixedPx ? placement.GapPx
            : Math.Max(4d, Math.Round(style.FontSizePx * (inline ? .25d : .16d)));
        double x = stroke;
        List<LeadInUnitRect> units = [];
        for (int i = 0; i < shape.Count; i++)
        {
            double width = size, height = size, center = 0;
            switch (shape.Kind)
            {
                case LeadInShapeKind.VolumeBars:
                    double max = Math.Max(4, size);
                    height = max - (max - max / Math.Clamp(shape.HeightRatio, 1, 10)) * i / Math.Max(1, shape.Count - 1);
                    width = Math.Max(2, size * shape.ColumnWidthRatio);
                    center = shape.VerticalAlign switch { LeadInVerticalAlign.Top => (height - max) / 2,
                        LeadInVerticalAlign.Bottom => (max - height) / 2, _ => 0 };
                    break;
                case LeadInShapeKind.Capsule:
                    width = size * 1.15;
                    height = size * .56;
                    break;
                case LeadInShapeKind.Text:
                    var mark = GetLayout(shape.MarkTexts[i], LayoutOptionsFor(appearance with { FontSizePx = (float)size }));
                    width = Math.Max(size * .6, mark.InkBounds is { } b ? b.Right - b.Left : mark.Width);
                    height = Math.Max(size * .6, mark.InkBounds is { } h ? h.Bottom - h.Top : size);
                    break;
            }
            units.Add(new(x, center - height / 2, x + width, center + height / 2));
            x += width + size * shape.SpacingRatio + 2 * stroke;
        }
        var bounds = new LeadInGeometry { UnitRects = [.. units], UnitSizePx = size, GroupLeft = 0,
            GroupRight = units[^1].Right + stroke, GroupTop = units.Min(r => r.Top) - stroke,
            GroupBottom = units.Max(r => r.Bottom) + stroke, StrokeScale = spec.Appearance.Mode == LeadInAppearanceMode.Custom
                ? 1 : LeadInStyleResolver.ResolveStrokeScale(style, shape, size) };
        double left = placement.Position switch
        {
            LeadInPosition.InlinePrefix => baseInk.Left - style.MaxStrokeWidthPx - gap - bounds.GroupRight,
            LeadInPosition.AboveStart => baseInk.Left - stroke,
            _ => (baseInk.Left + baseInk.Right - bounds.GroupRight) / 2,
        };
        double y = inline ? (baseInk.Top + baseInk.Bottom) / 2 : groupInk.Top - style.MaxStrokeWidthPx - gap - bounds.GroupBottom;
        return Offset(bounds, left + placement.OffsetXPx, y + placement.OffsetYPx);
    }

    private static LeadInGeometry Offset(LeadInGeometry g, double x, double y) => g with
    {
        GroupLeft = g.GroupLeft + x, GroupRight = g.GroupRight + x, GroupTop = g.GroupTop + y, GroupBottom = g.GroupBottom + y,
        UnitRects = [.. g.UnitRects.Select(r => new LeadInUnitRect(r.Left + x, r.Top + y, r.Right + x, r.Bottom + y))],
    };

    internal static CanvasPoint[] RectCorners(LeadInGeometry g, double x = 0, double y = 0) =>
        [new(g.GroupLeft + x, g.GroupTop + y), new(g.GroupRight + x, g.GroupTop + y),
         new(g.GroupRight + x, g.GroupBottom + y), new(g.GroupLeft + x, g.GroupBottom + y)];

    private static IReadOnlyList<CanvasPoint> LineCorners(SceneLineSample sample) => sample.LeadIn?.Geometry is { } lead
        ? [.. sample.Geometry!.Corners(), .. RectCorners(lead).Select(sample.Geometry.Transform)] : sample.Geometry!.Corners();
}
