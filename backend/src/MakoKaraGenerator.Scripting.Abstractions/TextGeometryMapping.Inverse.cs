using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting;

public sealed partial class TextGeometryMapping
{
    /// <summary>从最后一步倒推源点。域外、折叠、多解或无法验证的结果均返回 false。</summary>
    public bool TryMapBack(Point2 canvasPoint, out Point2 localPoint)
    {
        localPoint = default;
        Point2 current = canvasPoint;
        try
        {
            if (Plane is not null && !Plane.TryInverse(canvasPoint, out current)) return false;
            for (int i = Steps.Length - 1; i >= 0; i--)
            {
                switch (Steps[i])
                {
                    case Affine affine when affine.Matrix.TryInverse(out var inverse): current = inverse.Map(current); break;
                    case Grid grid when InvertGrid(grid.Warp, current, out var source): current = source; break;
                    case Deformer d when d.Invert(current, out var result): current = result; break;
                    default: return false;
                }
            }
            if (!Near(MapPoint(current), canvasPoint)) return false;
            localPoint = current;
            return true;
        }
        catch (Exception e) when (e is EffectOutputException or ArgumentException or ArithmeticException)
        {
            return false;
        }
    }

    private static bool Near(Point2 a, Point2 b) => double.Hypot(a.X - b.X, a.Y - b.Y) <= 1e-6;

    private static bool InvertGrid(GridWarp warp, Point2 point, out Point2 result)
    {
        result = default;
        bool found = false;
        for (int i = 0; i < warp.TriangleIndices.Length; i += 3)
        {
            int a = warp.TriangleIndices[i], b = warp.TriangleIndices[i + 1], c = warp.TriangleIndices[i + 2];
            var src = warp.SourceVertices;
            var dst = warp.DestinationVertices;
            double den = Cross(dst[a], dst[b], dst[c]);
            double u = Cross(dst[a], point, dst[c]) / den, v = Cross(dst[a], dst[b], point) / den;
            if (u < -1e-10 || v < -1e-10 || u + v > 1 + 1e-10) continue;
            var box = warp.Domain;
            Point2 next = new(
                Math.Clamp(src[a].X + u * (src[b].X - src[a].X) + v * (src[c].X - src[a].X), box.Left, box.Right),
                Math.Clamp(src[a].Y + u * (src[b].Y - src[a].Y) + v * (src[c].Y - src[a].Y), box.Top, box.Bottom));
            if (found && !Near(next, result)) return false;
            found = true;
            result = next;
        }
        return found;
    }

    public sealed partial class Deformer
    {
        internal bool Invert(Point2 point, out Point2 result)
        {
            result = point;
            double x = point.X - Origin.X, y = point.Y - Origin.Y;
            switch (Shape)
            {
                case WaveSpec w: result = new(point.X, point.Y - w.Amplitude * Math.Sin(w.Frequency * x + w.Phase)); break;
                case ShearSpec s:
                    double det = 1 - s.X * s.Y;
                    result = new(Origin.X + (x - s.X * y) / det, Origin.Y + (y - s.Y * x) / det);
                    break;
                case BendSpec b when b.Curvature != 0:
                    double k = b.Curvature;
                    double length = double.Hypot(x * k, 1 - y * k);
                    if (length == 0) return false;
                    result = new(Origin.X + Math.Atan2(x * k, 1 - y * k) / k,
                        Origin.Y + (2 * y - k * (x * x + y * y)) / (1 + length));
                    break;
                case TwistSpec t: result = Rotate(x, y, -t.Angle); break;
                case RadialSpec r: result = Radial(point, r, 1 / r.Factor); break;
                case CageSpec c: return InvertGrid(c.Grid, point, out result);
                case PathSpec p when p.Mode == PathDeformationMode.Rigid:
                    var at = At(p, 0);
                    x = point.X - at.Position.X; y = point.Y - at.Position.Y;
                    result = new(Origin.X + x * at.Tangent.X + y * at.Tangent.Y,
                        Origin.Y + x * at.Normal.X + y * at.Normal.Y);
                    break;
                case PathSpec p: return InvertPath(p, point, out result);
                case DisplaceSpec: return Solve(point, point, out result);
            }
            return true;
        }

        private bool InvertPath(PathSpec path, Point2 point, out Point2 result)
        {
            result = default;
            bool found = false;
            double offset = -path.Progress * path.Path.Length;
            var edges = path.Path.Segments;
            for (int i = 0; i < edges.Length; i++)
            {
                var edge = edges[i];
                var n = edge.Normal;
                double x = point.X - edge.Start.X, y = point.Y - edge.Start.Y;
                double along = x * n.Y - y * n.X;
                double initialX = Origin.X + offset + along;
                offset += edge.Length;
                if ((i > 0 && along < -1) || (i < edges.Length - 1 && along > edge.Length + 1)) continue;
                if (!Solve(point, new(initialX, Origin.Y + x * n.X + y * n.Y), out var next)) continue;
                if (found && !Near(next, result)) return false;
                result = next;
                found = true;
            }
            return found;
        }

        private bool Solve(Point2 target, Point2 initial, out Point2 result)
        {
            result = initial;
            for (int i = 0; i < 12; i++)
            {
                var actual = Map(result);
                var (u, v) = Jacobian(result);
                double x = actual.X - target.X, y = actual.Y - target.Y;
                if (double.Hypot(x, y) <= 1e-8) return true;
                double det = u.X * v.Y - u.Y * v.X;
                result = new(result.X - (v.Y * x - v.X * y) / det, result.Y - (u.X * y - u.Y * x) / det);
            }
            return false;
        }
    }
}
