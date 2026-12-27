namespace MakoKaraGenerator.Scripting.V2;

/// <summary>文字平面的有限齐次变换。画布右、下、朝向观察者分别为正 X、Y、Z，旋转单位为弧度。</summary>
public readonly record struct Transform3D
{
    // 最后一行固定为 (0,0,0,1)。不允许脚本提供任意透视分母。
    internal readonly record struct Row(double X, double Y, double Z, double T)
    {
        internal Row Compose(Transform3D m) => new(
            X * m.U.X + Y * m.V.X + Z * m.W.X, X * m.U.Y + Y * m.V.Y + Z * m.W.Y,
            X * m.U.Z + Y * m.V.Z + Z * m.W.Z, X * m.U.T + Y * m.V.T + Z * m.W.T + T);
        internal bool Finite => double.IsFinite(X) && double.IsFinite(Y) && double.IsFinite(Z) && double.IsFinite(T);
    }
    internal Row U { get; }
    internal Row V { get; }
    internal Row W { get; }
    internal bool IsValid { get; }
    private Transform3D(Row u, Row v, Row w)
    {
        if (!u.Finite || !v.Finite || !w.Finite)
            throw new EffectOutputException("InvalidTransform3D", "文字平面变换必须有限。");
        U = u; V = v; W = w; IsValid = true;
    }

    /// <summary>恒等变换。默认结构不是有效变换。</summary>
    public static Transform3D Identity { get; } = Scale(1, 1, 1);
    /// <summary>平移，单位为逻辑像素。</summary>
    public static Transform3D Translate(double x, double y, double z) => new(new(1, 0, 0, x), new(0, 1, 0, y), new(0, 0, 1, z));
    /// <summary>按轴缩放。平面允许零面积。</summary>
    public static Transform3D Scale(double x, double y, double z) => new(new(x, 0, 0, 0), new(0, y, 0, 0), new(0, 0, z, 0));
    /// <summary>绕 X 轴旋转。</summary>
    public static Transform3D RotateX(double angle)
    {
        var (s, c) = Math.SinCos(angle);
        return new(new(1, 0, 0, 0), new(0, c, -s, 0), new(0, s, c, 0));
    }
    /// <summary>绕 Y 轴旋转。</summary>
    public static Transform3D RotateY(double angle)
    {
        var (s, c) = Math.SinCos(angle);
        return new(new(c, 0, s, 0), new(0, 1, 0, 0), new(-s, 0, c, 0));
    }
    /// <summary>绕 Z 轴旋转。</summary>
    public static Transform3D RotateZ(double angle)
    {
        var (s, c) = Math.SinCos(angle);
        return new(new(c, -s, 0, 0), new(s, c, 0, 0), new(0, 0, 1, 0));
    }
    /// <summary>以局部文字平面上的点为枢轴。</summary>
    public static Transform3D Around(Point2 pivot, Transform3D transform) =>
        Translate(pivot.X, pivot.Y, 0).Compose(transform).Compose(Translate(-pivot.X, -pivot.Y, 0));
    /// <summary>按父 × 子组合。先执行 child，再执行本变换。</summary>
    public Transform3D Compose(Transform3D child) => !IsValid || !child.IsValid
        ? throw new EffectOutputException("InvalidTransform3D", "不能组合默认平面变换。")
        : new(U.Compose(child), V.Compose(child), W.Compose(child));

    internal static Transform3D Lift(Affine2 m) => new(new(m.A, m.C, 0, m.Tx), new(m.B, m.D, 0, m.Ty), new(0, 0, 1, 0));
    internal Transform3D InWorld(Affine2 world)
    {
        if (!world.TryInverse(out var inverse)) throw new EffectOutputException("InvalidTransform3D", "文字变换的参考系不可逆。");
        return Lift(world).Compose(this).Compose(Lift(inverse));
    }
}

/// <summary>组相机。透视光轴通过逻辑画布中心，Z=0 的文字与原画布对齐。</summary>
public readonly record struct Camera25D
{
    internal double Fov { get; }
    internal double Near { get; }
    internal double Far { get; }
    internal bool IsValid => Near > 0 && Near < Far;
    private Camera25D(double fov, double near, double far) { Fov = fov; Near = near; Far = far; }

    /// <summary>正交相机，默认不裁切有限深度。</summary>
    public static Camera25D Orthographic() => new(0, 1, double.MaxValue);
    /// <summary>透视相机。垂直视角为 (0,π) 弧度，近远裁剪距离为自相机起算的正逻辑像素。</summary>
    public static Camera25D Perspective(double fov, double near = 1, double far = 1_000_000)
    {
        if (!(fov > 0 && fov < Math.PI && Math.Tan(fov / 2) > 0 && near > 0 && near < far && double.IsFinite(far)))
            throw new EffectOutputException("InvalidCamera25D", "透视相机要求 0 < fov < π，且 0 < near < far，参数必须有限。");
        return new(fov, near, far);
    }
}

/// <summary>单点投影。Depth 越大越靠近观察者；IsClipped 为真时 Position 为零，不做透视除法。</summary>
public readonly record struct ProjectedPoint25D(Point2 Position, double Depth, bool IsFrontFacing, bool IsClipped);
