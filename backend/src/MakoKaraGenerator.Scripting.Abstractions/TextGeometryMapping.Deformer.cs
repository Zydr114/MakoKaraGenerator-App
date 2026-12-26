using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting;

public sealed partial class TextGeometryMapping
{
    internal abstract record Spec;
    internal sealed record WaveSpec(double Amplitude, double Frequency, double Phase) : Spec;
    internal sealed record BendSpec(double Curvature) : Spec;
    internal sealed record TwistSpec(double Angle) : Spec;
    internal sealed record ShearSpec(double X, double Y) : Spec;
    internal sealed record RadialSpec(Point2 Center, double Radius, double Factor) : Spec;
    internal sealed record CageSpec(GridWarp Grid) : Spec;
    internal sealed record PathSpec(Contour Path, PathDeformationMode Mode, double Progress) : Spec;
    internal sealed record DisplaceSpec(CurlField Field, double Strength) : Spec;

    /// <summary>不可变变形步骤。只允许 Deform 工厂构造的封闭、确定性 CPU 映射。</summary>
    public sealed partial class Deformer : Step
    {
        private readonly Rect2 _bounds;
        internal double Height => _bounds.Height;
        private Point2 Origin => _bounds.Center;
        private double Radius => Math.Max(1, Math.Max(_bounds.Width, _bounds.Height) / 2);
        internal Spec Shape { get; }

        internal Deformer(Spec shape, Rect2 bounds = default)
        {
            Shape = shape;
            _bounds = bounds;
            switch (shape)
            {
                case WaveSpec w:
                    Point2.Finite(w.Amplitude); Point2.Finite(w.Frequency); Point2.Finite(w.Phase);
                    break;
                case BendSpec b: Point2.Finite(b.Curvature); break;
                case TwistSpec t: Point2.Finite(t.Angle); break;
                case ShearSpec s:
                    Point2.Finite(s.X); Point2.Finite(s.Y);
                    if (!double.IsFinite(s.X * s.Y) || s.X * s.Y >= 1) throw Fold();
                    break;
                case DisplaceSpec d: Point2.Finite(d.Strength); break;
            }
        }

        internal Deformer Place(Rect2 bounds) => new(Shape, bounds);
        internal static EffectOutputException Fold() => new("InvalidDeformerFold", "解析变形不能折叠、重叠或产生奇异映射。");

        /// <summary>步骤在其定义域内是否恒等。</summary>
        public bool IsIdentity => Shape switch
        {
            WaveSpec w => w.Amplitude == 0 || w.Frequency == 0 && Math.Sin(w.Phase) == 0,
            BendSpec b => b.Curvature == 0,
            TwistSpec t => t.Angle == 0,
            ShearSpec s => s.X == 0 && s.Y == 0,
            RadialSpec r => r.Factor == 1,
            CageSpec c => c.Grid.IsIdentity,
            DisplaceSpec d => d.Strength == 0,
            _ => false,
        };

        internal Point2 Map(Point2 point)
        {
            try { return Evaluate(point); }
            catch (ArgumentOutOfRangeException) { throw Invalid("解析变形结果或噪声坐标超出可表示范围。"); }
        }

        private Point2 Evaluate(Point2 point)
        {
            double x = point.X - Origin.X, y = point.Y - Origin.Y;
            switch (Shape)
            {
                case WaveSpec w: return new(point.X, point.Y + w.Amplitude * Math.Sin(w.Frequency * x + w.Phase));
                case BendSpec b:
                    double k = b.Curvature;
                    if (k == 0) return point;
                    double a = k * x;
                    if (Math.Abs(a) >= Math.PI || 1 - k * y <= 0) throw Fold();
                    double h = Math.Sin(a * .5);
                    return new(Origin.X + Math.Sin(a) / k * (1 - k * y), Origin.Y + y * Math.Cos(a) + 2 * h * h / k);
                case TwistSpec t: return Rotate(x, y, t.Angle);
                case ShearSpec s: return new(point.X + s.X * y, point.Y + s.Y * x);
                case RadialSpec r: return Radial(point, r, r.Factor);
                case CageSpec c: return c.Grid.MapPoint(point);
                case DisplaceSpec d:
                    if (d.Strength == 0) return point;
                    var vector = d.Field.Sample(point);
                    return new(point.X + vector.X * d.Strength, point.Y + vector.Y * d.Strength);
                case PathSpec p:
                    bool rigid = p.Mode == PathDeformationMode.Rigid;
                    var at = At(p, rigid ? 0 : x);
                    return new(at.Position.X + (rigid ? x * at.Tangent.X : 0) + y * at.Normal.X,
                        at.Position.Y + (rigid ? x * at.Tangent.Y : 0) + y * at.Normal.Y);
                default: throw Invalid("未知变形步骤。");
            }
        }

        private Point2 Rotate(double x, double y, double angle)
        {
            var (sin, cos) = Math.SinCos(angle / (1 + (x * x + y * y) / (Radius * Radius)));
            return new(Origin.X + x * cos - y * sin, Origin.Y + x * sin + y * cos);
        }

        private static Point2 Radial(Point2 point, RadialSpec r, double factor)
        {
            double dx = point.X - r.Center.X, dy = point.Y - r.Center.Y;
            double u = double.Hypot(dx, dy) / r.Radius;
            if (u >= 1) return point;
            double scale = factor / (1 + (factor - 1) * u);
            return new(r.Center.X + dx * scale, r.Center.Y + dy * scale);
        }

        internal double PathScale(PathSpec p)
        {
            if (p.Mode == PathDeformationMode.Rigid) return 1;
            // The averaging chord changes at speed <= 2 and is at least h long.
            // Thus |normal'| <= 2/h and |y| <= Height/2 on the advance rectangle.
            return Math.Sqrt(Math.Pow(1 + Height / Window(p), 2) + 1);
        }

        private double Window(PathSpec p) => Math.Min(Math.Max(1, Height / 2), p.Path.Length / 4);

        private PathSample At(PathSpec p, double x)
        {
            double distance = p.Progress * p.Path.Length + x;
            if (p.Mode == PathDeformationMode.Rigid) return p.Path.SampleByLength(distance);
            // Smooth the normal across polyline joints. The centre line itself follows exact arc length.
            double h = Window(p);
            var a = Extended(p.Path, distance - h);
            var b = Extended(p.Path, distance + h);
            double length = double.Hypot(b.X - a.X, b.Y - a.Y);
            // Reject a cusp whose averaging chord is too short to define a stable normal.
            if (length < h) throw Fold();
            Vector2 tangent = new((b.X - a.X) / length, (b.Y - a.Y) / length);
            return new(Extended(p.Path, distance), tangent, new(-tangent.Y, tangent.X));
        }

        private static Point2 Extended(Contour path, double distance)
        {
            var sample = path.SampleByLength(distance);
            double delta = distance - Math.Clamp(distance, 0, path.Length);
            return new(sample.Position.X + sample.Tangent.X * delta, sample.Position.Y + sample.Tangent.Y * delta);
        }

        internal Vector2 Vector(Point2 point, Vector2 vector)
        {
            if (Shape is CageSpec cage) return cage.Grid.MapVectorAt(point, vector);
            if (Shape is ShearSpec s) return new(vector.X + vector.Y * s.X, vector.Y + vector.X * s.Y);
            if (Shape is WaveSpec w) return new(vector.X, vector.Y + vector.X * w.Amplitude * w.Frequency *
                Math.Cos((point.X - Origin.X) * w.Frequency + w.Phase));
            var (u, v) = Jacobian(point);
            return new(u.X * vector.X + v.X * vector.Y, u.Y * vector.X + v.Y * vector.Y);
        }

        internal (Vector2 X, Vector2 Y) Jacobian(Point2 point)
        {
            const double h = 1e-4;
            var left = Map(new(point.X - h, point.Y));
            var right = Map(new(point.X + h, point.Y));
            var top = Map(new(point.X, point.Y - h));
            var bottom = Map(new(point.X, point.Y + h));
            Vector2 u = new((right.X - left.X) / (2 * h), (right.Y - left.Y) / (2 * h));
            Vector2 v = new((bottom.X - top.X) / (2 * h), (bottom.Y - top.Y) / (2 * h));
            if (u.X * v.Y - u.Y * v.X <= 0) throw Fold();
            return (u, v);
        }

        /// <inheritdoc/>
        public override bool Equals(Step? other) => other is Deformer d && Shape == d.Shape && _bounds == d._bounds;
        /// <inheritdoc/>
        public override int GetHashCode() => HashCode.Combine(Shape, _bounds);
    }
}
