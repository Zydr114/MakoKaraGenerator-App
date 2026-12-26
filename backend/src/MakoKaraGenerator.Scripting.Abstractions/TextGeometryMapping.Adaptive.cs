using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting;

public sealed partial class TextGeometryMapping
{
    // Exclude the installed canvas from positions, but include its linear part
    // when measuring error. A .2 logical pixel miss can be several output pixels.
    internal TextGeometryProjectionMesh ProjectForDrawing(Rect2 rect, TextGeometryProjectionBudget budget,
        Affine2 canvas, CancellationToken token)
        => Plane is not null
            ? ProjectMesh(Planar!.ProjectForDrawing(rect, budget, canvas, token), budget, canvas, token)
            : Steps.Any(static step => step is Deformer)
            ? Adaptive(rect, budget, token, canvas) : ProjectRectangle(rect, budget, token);

    // One conforming source grid for the whole chain. An interval is split along
    // its entire row/column, so adjacent triangles never acquire T junctions.
    private TextGeometryProjectionMesh Adaptive(Rect2 rect, TextGeometryProjectionBudget budget, CancellationToken token, Affine2? canvas = null)
    {
        int orientation = 1;
        double dx = rect.Width / 4, dy = rect.Height / 2;
        foreach (var step in Steps)
        {
            if (step is Affine a && a.Matrix.A * a.Matrix.D < a.Matrix.B * a.Matrix.C) orientation *= -1;
            var grid = step switch { Grid g => g.Warp, Deformer { Shape: CageSpec c } => c.Grid, _ => null };
            if (grid is not null)
            {
                dx = Math.Min(dx, grid.Domain.Width / grid.Columns);
                dy = Math.Min(dy, grid.Domain.Height / grid.Rows);
            }
            if (step is not Deformer { IsIdentity: false } d) continue;
            switch (d.Shape)
            {
                case WaveSpec w: dx = Math.Min(dx, Math.PI / (2 * Math.Abs(w.Frequency))); break;
                case DisplaceSpec f:
                    dx = Math.Min(dx, .25 / f.Field.Frequency);
                    dy = Math.Min(dy, .25 / f.Field.Frequency);
                    break;
                case RadialSpec r:
                    dx = Math.Min(dx, r.Radius / 2);
                    dy = Math.Min(dy, r.Radius / 2);
                    break;
                case PathSpec { Mode: PathDeformationMode.Continuous } p:
                    dx = Math.Min(dx, p.Path.Length / 8);
                    break;
            }
        }

        bool checkPhase = Steps.Skip(1).Any(static step => step is Deformer { Shape: WaveSpec or DisplaceSpec });
        bool checkLocalFold = Steps.Any(static step => step is Deformer
            { Shape: DisplaceSpec or PathSpec { Mode: PathDeformationMode.Continuous } });
        var xs = Axis(rect.Left, rect.Right, dx);
        var ys = Axis(rect.Top, rect.Bottom, dy);
        for (int pass = 0; ; pass++)
        {
            token.ThrowIfCancellationRequested();
            if (xs.Length > TextGeometryProjectionBudget.MaximumVertices / ys.Length) throw TooComplex();
            int count = xs.Length * ys.Length;
            budget.Reserve(count);
            var source = new Point2[count];
            var destination = new Point2[count];
            for (int row = 0; row < ys.Length; row++)
            {
                token.ThrowIfCancellationRequested();
                for (int col = 0; col < xs.Length; col++)
                {
                    int i = row * xs.Length + col;
                    source[i] = new(xs[col], ys[row]);
                    destination[i] = checkLocalFold ? CheckedPoint(source[i]) : MapPoint(source[i]);
                }
            }

            bool[] splitX = new bool[xs.Length - 1], splitY = new bool[ys.Length - 1];
            bool refine = false;
            for (int row = 0; row < ys.Length - 1; row++)
            {
                token.ThrowIfCancellationRequested();
                for (int col = 0; col < xs.Length - 1; col++)
                {
                    int a = row * xs.Length + col, b = a + 1, c = a + xs.Length, d = c + 1;
                    bool horizontal = Error(a, b) || Error(c, d);
                    bool vertical = Error(a, c) || Error(b, d);
                    bool reversed = rect.Width > 0 && rect.Height > 0 &&
                        (orientation * Cross(destination[a], destination[b], destination[d]) <= 0 ||
                         orientation * Cross(destination[a], destination[d], destination[c]) <= 0);
                    if (!horizontal && !vertical && (reversed || Error(a, d)))
                        horizontal = vertical = true;
                    splitX[col] |= horizontal;
                    splitY[row] |= vertical;
                    refine |= horizontal || vertical;
                    if (reversed && pass >= 6) throw Deformer.Fold();
                }
            }
            if (refine)
            {
                if (pass >= 12) throw TooComplex();
                xs = Refine(xs, splitX);
                ys = Refine(ys, splitY);
                continue;
            }

            var indices = ImmutableArray.CreateBuilder<ushort>((xs.Length - 1) * (ys.Length - 1) * 6);
            if (rect.Width > 0 && rect.Height > 0)
            {
                CheckBoundary(destination, xs.Length, ys.Length, token);
                for (int row = 0; row < ys.Length - 1; row++)
                    for (int col = 0; col < xs.Length - 1; col++)
                    {
                        int a = row * xs.Length + col, b = a + 1, c = a + xs.Length, d = c + 1;
                        indices.Add((ushort)a); indices.Add((ushort)b); indices.Add((ushort)d);
                        indices.Add((ushort)a); indices.Add((ushort)d); indices.Add((ushort)c);
                    }
            }
            return new([.. source], [.. destination], indices.ToImmutable());

            bool Error(int a, int b)
            {
                if (checkPhase && UnderSampled(source[a], source[b])) return true;
                var mid = Midpoint(source[a], source[b]);
                var p = checkLocalFold ? CheckedPoint(mid) : MapPoint(mid);
                var q = Midpoint(destination[a], destination[b]);
                Vector2 error = new(p.X - q.X, p.Y - q.Y);
                if (canvas is { } transform) error = ApplyVector(transform, error);
                return double.Hypot(error.X, error.Y) > .2;
            }
        }

        static Point2 Midpoint(Point2 a, Point2 b) => new(a.X + (b.X - a.X) / 2, a.Y + (b.Y - a.Y) / 2);

        static double[] Axis(double min, double max, double step)
        {
            double n = min == max ? 1 : Math.Max(1, Math.Ceiling((max - min) / step - 1e-10));
            if (!double.IsFinite(n) || n > TextGeometryProjectionBudget.MaximumVertices / 2 - 1) throw TooComplex();
            var points = new double[(int)n + 1];
            for (int i = 0; i < points.Length - 1; i++) points[i] = min + (max - min) * (i / n);
            points[^1] = max;
            return points;
        }

        static double[] Refine(double[] values, bool[] split)
        {
            var points = new double[values.Length + split.Count(static s => s)];
            int next = 0;
            for (int i = 0; i < split.Length; i++)
            {
                points[next++] = values[i];
                if (split[i]) points[next++] = values[i] + (values[i + 1] - values[i]) / 2;
            }
            points[^1] = values[^1];
            return points;
        }
    }

    // A preceding scale or shear can move an interval through entire wave periods.
    // Midpoint interpolation error then aliases to zero, so bound the phase span too.
    private bool UnderSampled(Point2 a, Point2 b)
    {
        foreach (var step in Steps)
        {
            switch (step)
            {
                case Affine m: a = Apply(m.Matrix, a); b = Apply(m.Matrix, b); break;
                case Grid g: a = g.Warp.MapPoint(a); b = g.Warp.MapPoint(b); break;
                case Deformer d:
                    if (d.IsIdentity && d.Shape is not CageSpec) continue;
                    if (d.Shape is WaveSpec w && Math.Abs((a.X - b.X) * w.Frequency) > Math.PI / 2 + 1e-8) return true;
                    if (d.Shape is DisplaceSpec f &&
                        Math.Max(Math.Abs(a.X - b.X), Math.Abs(a.Y - b.Y)) * f.Field.Frequency > .25 + 1e-8) return true;
                    a = d.Map(a); b = d.Map(b);
                    break;
            }
        }
        return false;
    }

    private Point2 CheckedPoint(Point2 point)
    {
        foreach (var step in Steps)
        {
            switch (step)
            {
                case Affine a: point = Apply(a.Matrix, point); break;
                case Grid g: point = g.Warp.MapPoint(point); break;
                case Deformer d:
                    if (d.Shape is DisplaceSpec or PathSpec { Mode: PathDeformationMode.Continuous })
                        d.Jacobian(point);
                    point = d.Map(point);
                    break;
            }
        }
        return point;
    }

    private static EffectOutputException TooComplex()
        => new("WarpGeometryBudgetExceeded", "解析变形在细分预算内无法满足投影误差。");

    // Positive triangles alone cannot certify global injectivity, e.g. a looping path.
    private static void CheckBoundary(Point2[] mapped, int cols, int rows, CancellationToken token)
    {
        List<Point2> ring = [];
        for (int x = 0; x < cols - 1; x++) ring.Add(mapped[x]);
        for (int y = 0; y < rows - 1; y++) ring.Add(mapped[(y + 1) * cols - 1]);
        for (int x = cols - 1; x > 0; x--) ring.Add(mapped[(rows - 1) * cols + x]);
        for (int y = rows - 1; y > 0; y--) ring.Add(mapped[y * cols]);
        ring.Add(ring[0]);
        var order = Enumerable.Range(0, ring.Count - 1).OrderBy(i => Math.Min(ring[i].X, ring[i + 1].X)).ToArray();
        int comparisons = 0;
        for (int k = 0; k < order.Length; k++)
        {
            token.ThrowIfCancellationRequested();
            int i = order[k];
            var a = ring[i]; var b = ring[i + 1];
            for (int l = k + 1; l < order.Length; l++)
            {
                int j = order[l];
                var c = ring[j]; var d = ring[j + 1];
                if (Math.Min(c.X, d.X) > Math.Max(a.X, b.X)) break;
                if (++comparisons > 1_000_000) throw TooComplex();
                int gap = Math.Abs(i - j);
                if (gap == 1 || gap == order.Length - 1 || Math.Min(c.Y, d.Y) > Math.Max(a.Y, b.Y) ||
                    Math.Min(a.Y, b.Y) > Math.Max(c.Y, d.Y)) continue;
                if (Cross(a, b, c) * Cross(a, b, d) <= 0 && Cross(c, d, a) * Cross(c, d, b) <= 0)
                    throw Deformer.Fold();
            }
        }
    }
}
