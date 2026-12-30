using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed partial class SkiaOverlayRenderer
{
    // 附着批次内仍然使用原图元的准入、图片借用及 SVG 预算。
    private static IEnumerable<OverlayBatch> Sources(PreparedRenderFrame frame)
    {
        foreach (var batch in frame.OverlayBatches)
            if (batch is AttachedBatch attached)
            {
                foreach (var item in attached.Items)
                {
                    if (item.Attachment.TimeUs != frame.TimeUs)
                        throw new PreparedFrameException("InvalidVisualTarget", "不能跨采样复用附着图元。");
                    yield return item.Source;
                }
            }
            else yield return batch;
    }

    private void DrawAttached(SKCanvas canvas, RenderRequest request, AttachedItem item, SKPaint paint,
        ImageSurfaceBudgetFrame resources, SvgRenderWorkBudget svgWork)
    {
        request.CancellationToken.ThrowIfCancellationRequested();
        var placed = item.Attachment;
        var mask = placed.Mask;
        if (mask.IsEmpty) return;
        var frame = request.PreparedFrame!;
        double opacity = placed.InheritOpacity ? AttachmentOpacity(frame, placed.Target) : 1;
        if (opacity <= 0) return;
        var geometry = placed.Geometry;
        var origin = placed.Origin;
        var box = SourceBounds(item.Source);
        var clip = placed.Clip ?? box;
        double left = Math.Max(Math.Max(box.Left, clip.Left) + origin.X, mask.Left - mask.Feather / 2);
        double right = Math.Min(Math.Min(box.Right, clip.Right) + origin.X, mask.Right + mask.Feather / 2);
        double top = Math.Max(box.Top, clip.Top) + origin.Y, bottom = Math.Min(box.Bottom, clip.Bottom) + origin.Y;
        if (right <= left || bottom <= top) return;
        Rect2 bounds = new(left, top, right, bottom);
        SKRect area = new((float)left, (float)top, (float)right, (float)bottom);
        if (!FiniteSvgBounds(area))
            throw new PreparedFrameException("UnsupportedNativeOverlay", "附着区域超出后端精度。");

        if (placed.Follow == GeometryFollow.Full && geometry.Mapping is { HasWarp: true } mapping)
        {
            // 有界恒等网格也只检查实际绘制区域。布局原点可能位于网格之外。
            var planar = mapping.Planar ?? mapping;
            if (planar.HasWarp && !SkiaTextWarpRenderer.HasEffectiveWarp(planar))
                foreach (var corner in SvgCorners(area)) planar.MapPoint(corner);
            textWarp.DrawWarpedTextLayer(device, surfaceBudget, canvas, request, placed.Target, mapping,
                bounds, resources, null, (local, _) => DrawSource(local), overlay: true);
            return;
        }

        // 仿射快路与局部跟随模式都在锚点处求值，不把父变换重复应用到图元。
        var projected = geometry.Project(origin);
        if (projected.IsClipped) return;
        var x = new Vector2(1, 0);
        var y = new Vector2(0, 1);
        if (placed.Follow == GeometryFollow.PositionRotation)
        {
            var angle = geometry.GetLocalRotation(origin);
            x = new(Math.Cos(angle), Math.Sin(angle));
            y = new(-x.Y, x.X);
        }
        else if (placed.Follow is GeometryFollow.Affine or GeometryFollow.Full)
        {
            x = geometry.MapVectorAt(origin, x);
            y = geometry.MapVectorAt(origin, y);
        }
        Affine2 matrix = new(x.X, x.Y, y.X, y.Y, projected.Position.X - origin.X * x.X - origin.Y * y.X,
            projected.Position.Y - origin.X * x.Y - origin.Y * y.Y);
        ValidateNativeUnitAffine(matrix);
        using var saved = new SKAutoCanvasRestore(canvas, true);
        canvas.Concat(NativeMatrix(matrix));
        DrawSource(canvas);

        void DrawSource(SKCanvas local)
        {
            using var restore = new SKAutoCanvasRestore(local, true);
            local.ClipRect(area);
            var deviceClip = local.DeviceClipBounds;
            if (deviceClip.IsEmpty) return;
            bool layer = opacity < 1 || mask.Feather > 0;
            using var budget = layer ? resources.Reserve(1, checked((long)deviceClip.Width * deviceClip.Height * 8), "AttachmentMask") : null;
            using var alpha = layer ? new SKPaint { ColorF = new(1, 1, 1, (float)opacity) } : null;
            if (layer) local.SaveLinearLayer(area, alpha);
            using (new SKAutoCanvasRestore(local, true))
            {
                local.Translate((float)origin.X, (float)origin.Y);
                DrawOverlayBatch(local, request, frame, item.Source, paint, resources, svgWork);
            }
            if (mask.Feather > 0) ApplyMask(local, mask);
        }
    }

    // 与 SweepMask.At 一致。左右羽化相交时，中点只抵达两条线性边较小的覆盖率。
    private static void ApplyMask(SKCanvas canvas, SweepMask mask)
    {
        double w = mask.Feather;
        bool left = double.IsFinite(mask.Left), right = double.IsFinite(mask.Right);
        double start = (left ? mask.Left : mask.Right) - w / 2;
        double end = (right ? mask.Right : mask.Left) + w / 2;
        if ((float)start >= (float)end)
            throw new PreparedFrameException("UnsupportedNativeOverlay", "扫字遮罩的羽化带低于后端精度。");
        SKColor[] colors;
        float[] positions;
        if (left && right)
        {
            var edge = (float)(w / (end - start));
            if (edge < .5f)
            {
                positions = [0, edge, 1 - edge, 1];
                colors = [SKColors.Transparent, SKColors.White, SKColors.White, SKColors.Transparent];
            }
            else
            {
                positions = [0, .5f, 1];
                colors = [SKColors.Transparent, SKColors.White.WithAlpha(OverlayByte(mask.At((start + end) / 2))), SKColors.Transparent];
            }
        }
        else
        {
            positions = [0, 1];
            colors = left ? [SKColors.Transparent, SKColors.White] : [SKColors.White, SKColors.Transparent];
        }
        using var shader = SKShader.CreateLinearGradient(new((float)start, 0), new((float)end, 0), colors, positions, SKShaderTileMode.Clamp);
        using var filter = new SKPaint { Shader = shader, BlendMode = SKBlendMode.DstIn };
        canvas.DrawPaint(filter);
    }

    private Rect2 SourceBounds(OverlayBatch source)
    {
        var unit = new SKRect(0, 0, 1, 1);
        IEnumerable<Point2> points = source switch
        {
            SpriteBatch b => SvgCorners(unit).Select(b.Sprites[0].UnitToWorld.Map),
            AtlasSpriteBatch b => SvgCorners(unit).Select(b.Sprites[0].UnitToWorld.Map),
            PathBatch b => SvgCorners(VectorProgram(b.Paths[0]).Bounds).Select(b.Paths[0].UnitToWorld.Map),
            DynamicVisualBatch { Path: { } path } => path.Contours.SelectMany(static contour => contour.Points),
            DynamicVisualBatch { Mesh: { } mesh } => mesh.Vertices.Select(static vertex => new Point2(vertex.Position.X, vertex.Position.Y)),
            _ => throw new PreparedFrameException("UnsupportedOverlayBatch", "非法附着图元。"),
        };
        double left = double.PositiveInfinity, top = left, right = double.NegativeInfinity, bottom = right;
        foreach (var point in points)
        {
            left = Math.Min(left, point.X); top = Math.Min(top, point.Y);
            right = Math.Max(right, point.X); bottom = Math.Max(bottom, point.Y);
        }
        return new(left, top, right, bottom);
    }

    private static double AttachmentOpacity(PreparedRenderFrame frame, TextTarget target)
    {
        var scene = frame.HierarchyScene;
        double value;
        string? id;
        if (target is TextTarget.Mark(var mark))
        {
            id = mark.NodeId.Value;
            value = frame.GetEffectiveMarkAppearance(mark).Opacity
                * scene.TextMarks.Single(m => m.NodeId == mark.NodeId.Value && m.Geometry.BindingId == mark.BindingId.Value).Opacity;
        }
        else
        {
            var token = target switch
            {
                TextTarget.Base(var basic) => new TokenFamilyTarget(basic.TokenId, basic.BindingId),
                TextTarget.Family(var family) => family,
                TextTarget.Cluster(var unit) => new TokenFamilyTarget(unit.TokenId, unit.BindingId),
                _ => null,
            };
            var binding = token?.BindingId ?? ((TextTarget.Line)target).Value.BindingId;
            var line = scene.Lines.Single(item => item.BindingId == binding.Value);
            id = line.ElementId;
            value = frame.GetLineOpacity(new(new(line.Content.Id), binding));
            if (token is not null)
            {
                var basic = new BaseTokenTarget(token.TokenId, binding);
                value *= target is (TextTarget.Base or TextTarget.Cluster { Value.RubyId: null })
                    && frame.BaseAppearances.TryGetValue(basic, out var appearance)
                    ? appearance.Opacity : frame.GetEffectiveTokenDrawingStyle(token).Opacity;
                if (LeadInSyntheticTokenId.TryParse(token.TokenId.Value, out var cue, out int index)
                    && line.LeadIn is { } lead && lead.CueId == cue && index < lead.Units.Length)
                    value *= lead.GroupBlinkOpacity * lead.Units[index].UnitOpacity;
                if (target is TextTarget.Cluster(var cluster)) value *= frame.GetClusterOpacity(cluster);
            }
        }
        if (frame.GroupOpacities.IsEmpty) return value;
        for (int depth = 0; id is not null; depth++)
        {
            if (depth > scene.Elements.Length) throw new PreparedFrameException("InvalidSceneIsolationTree", "附着目标的父树含环。");
            value *= frame.GroupOpacities.FirstOrDefault(entry => entry.Opacity.Target.NodeId.Value == id)?.Opacity.Factor ?? 1;
            id = scene.Elements.FirstOrDefault(node => node.Id == id)?.ParentId;
        }
        return value;
    }
}
