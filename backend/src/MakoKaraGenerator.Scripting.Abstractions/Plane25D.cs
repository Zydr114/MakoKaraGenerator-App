using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting;

// z=0 上的 4×4 透视投影。几何、裁剪、原生矩阵与局部坐标共用同一组齐次系数。
internal sealed record Plane25D
{
    internal Affine2 Numerator { get; }
    internal double P { get; }
    internal double Q { get; }
    internal double R { get; }
    internal double MinZ { get; }
    internal double MaxZ { get; }
    internal bool SideOn { get; }
    internal bool Front { get; }
    private readonly Transform3D _transform;
    private readonly Point2 _center;
    private readonly double _focal;

    internal Plane25D(Transform3D matrix, Camera25D camera, Point2 center)
        : this(matrix, center, camera.Fov == 0 ? 0 : center.Y / Math.Tan(camera.Fov / 2), camera.Near, camera.Far)
    {
        if (!camera.IsValid || camera.Fov != 0 && _focal <= 0)
            throw new EffectOutputException("InvalidCamera25D", "无效的相机或画布。");
    }

    private Plane25D(Transform3D m, Point2 c, double focal, double near, double far)
    {
        if (!m.IsValid || !double.IsFinite(focal))
            throw new EffectOutputException("InvalidTransform3D", "投影矩阵超出范围。");
        _transform = m; _center = c; _focal = focal;
        MinZ = focal == 0 ? double.MinValue : focal - far;
        MaxZ = focal == 0 ? double.MaxValue : focal - near;
        if (focal != 0 && !(MaxZ < focal && MaxZ > MinZ))
            throw new EffectOutputException("InvalidCamera25D", "相机裁剪距离超出可表示范围。");
        P = focal == 0 ? 0 : -m.W.X / focal;
        Q = focal == 0 ? 0 : -m.W.Y / focal;
        R = focal == 0 ? 1 : 1 - m.W.T / focal;
        var a = Numerator = new(m.U.X + c.X * P, m.V.X + c.Y * P, m.U.Y + c.X * Q, m.V.Y + c.Y * Q,
            m.U.T + c.X * (R - 1), m.V.T + c.Y * (R - 1));
        double det = a.A * (a.D * R - a.Ty * Q) - a.C * (a.B * R - a.Ty * P) + a.Tx * (a.B * Q - a.D * P);
        if (!double.IsFinite(det)) throw new EffectOutputException("InvalidTransform3D", "透视矩阵溢出。");
        SideOn = Math.Abs(det) < 1e-12;
        Front = !SideOn && det > 0;
    }

    // 绘制路径已安装 W，逻辑系改用 W^-1 × H × W。焦距保留画布单位。
    internal Plane25D InBasis(Affine2 world)
    {
        if (!world.TryInverse(out var inverse)) throw new EffectOutputException("InvalidTransform3D", "画布参考系不可逆。");
        return new(_transform.InWorld(inverse), inverse.Map(_center), _focal, _focal - MaxZ, _focal - MinZ);
    }
    internal double Depth(Point2 p) => _transform.W.X * p.X + _transform.W.Y * p.Y + _transform.W.T;
    internal double Denominator(Point2 p) => P * p.X + Q * p.Y + R;
    internal Point2 Divide(Point2 p)
    {
        double w = Denominator(p);
        var q = Numerator.Map(p);
        if (w <= 0 || !float.IsFinite((float)(q.X / w)) || !float.IsFinite((float)(q.Y / w)))
            throw new EffectOutputException("InvalidTransform3D", "投影坐标超出范围。");
        return new(q.X / w, q.Y / w);
    }
    internal ProjectedPoint25D Project(Point2 p)
    {
        double z = Depth(p);
        if (!double.IsFinite(z)) throw new EffectOutputException("InvalidTransform3D", "投影深度超出范围。");
        bool clipped = z < MinZ || z > MaxZ;
        return new(clipped ? default : Divide(p), z, Front, clipped);
    }
    internal Vector2 Vector(Point2 p, Vector2 v)
    {
        var result = Project(p);
        if (result.IsClipped) return default;
        double w = Denominator(p), dw = P * v.X + Q * v.Y;
        return new((Numerator.A * v.X + Numerator.C * v.Y - result.Position.X * dw) / w,
            (Numerator.B * v.X + Numerator.D * v.Y - result.Position.Y * dw) / w);
    }
    internal bool TryInverse(Point2 canvas, out Point2 p)
    {
        p = default;
        if (SideOn) return false;
        var a = Numerator;
        var matrix = new Affine2(a.A - canvas.X * P, a.B - canvas.Y * P, a.C - canvas.X * Q,
            a.D - canvas.Y * Q, a.Tx - canvas.X * R, a.Ty - canvas.Y * R);
        if (!matrix.TryInverse(out var inverse)) return false;
        p = inverse.Map(default);
        return !Project(p).IsClipped;
    }
}
