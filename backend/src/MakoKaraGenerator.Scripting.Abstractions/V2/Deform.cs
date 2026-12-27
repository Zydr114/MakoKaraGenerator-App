using static MakoKaraGenerator.Scripting.TextGeometryMapping;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>沿路径连续弯曲，或将整个目标刚性对齐单个切线。</summary>
public enum PathDeformationMode
{
    /// <summary>横坐标沿路径弧长推进，纵坐标沿平滑法线偏移。</summary>
    Continuous,
    /// <summary>按指定位置的切线和法线整体放置。</summary>
    Rigid,
}

/// <summary>封闭的 CPU 旋度场，不持有贴图、回调或帧状态。</summary>
public sealed record CurlField
{
    internal CurlField(double frequency, uint seed)
    {
        Point2.Finite(frequency);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(frequency);
        Frequency = frequency;
        Seed = seed;
    }

    /// <summary>每逻辑像素的噪声格数。</summary>
    public double Frequency { get; }
    /// <summary>噪声种子。</summary>
    public uint Seed { get; }
    /// <summary>在逻辑位置采样确定性旋度。</summary>
    public Vector2 Sample(Point2 point) => Noise.Curl(point.X * Frequency, point.Y * Frequency, Seed);
}

/// <summary>构造不可变变形步骤。追加到目标时，局部原点取 Advance 中心；独立使用时为 (0,0)。</summary>
public static class Deform
{
    /// <summary>沿 Y 正弦偏移，频率单位为弧度/逻辑像素，相位为弧度。</summary>
    public static Deformer Wave(double amplitude, double frequency, double phase = 0)
        => new(new WaveSpec(amplitude, frequency, phase));

    /// <summary>围绕局部原点弯折成圆弧，曲率单位为弧度/逻辑像素。</summary>
    public static Deformer Bend(double curvature) => new(new BendSpec(curvature));

    /// <summary>绕中心扭转，中心角度为弧度，随距离平滑衰减。</summary>
    public static Deformer Twist(double angle) => new(new TwistSpec(angle));

    /// <summary>在指定逻辑圆内向外膨胀，强度非负。</summary>
    public static Deformer Bulge(Point2 center, double radius, double strength)
        => Radial(center, radius, strength, false);

    /// <summary>在指定逻辑圆内向内收缩，强度非负。</summary>
    public static Deformer Pinch(Point2 center, double radius, double strength)
        => Radial(center, radius, strength, true);

    private static Deformer Radial(Point2 center, double radius, double strength, bool pinch)
    {
        Point2.Finite(radius);
        Point2.Finite(strength);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(radius);
        ArgumentOutOfRangeException.ThrowIfNegative(strength);
        return new(new RadialSpec(center, radius, pinch ? 1 / (1 + strength) : 1 + strength));
    }

    /// <summary>同时施加 X 和 Y 切变，要求 1 − x·y 为正。</summary>
    public static Deformer Shear(double x, double y) => new(new ShearSpec(x, y));

    /// <summary>将局部原点对齐单条路径的指定弧长比例，超出两端的部分按端点切线延伸。</summary>
    public static Deformer FollowPath(Path2 path, PathDeformationMode mode = PathDeformationMode.Continuous,
        double progress = .5)
    {
        ArgumentNullException.ThrowIfNull(path);
        if (!Enum.IsDefined(mode)) throw new ArgumentOutOfRangeException(nameof(mode));
        if (path.Contours.Length != 1 || path.Length <= 0)
            throw new ArgumentException("路径变形需要单条非空轮廓。", nameof(path));
        PathMath.Unit(progress);
        return new(new PathSpec(path.Contours[0], mode, progress));
    }

    /// <summary>把已验证的规范网格作为一个可追加的变形步骤，保留定义域。</summary>
    public static Deformer CageGrid(GridWarp grid)
    {
        ArgumentNullException.ThrowIfNull(grid);
        return new(new CageSpec(grid));
    }

    /// <summary>创建以每逻辑像素格数为频率的纯 CPU 旋度场。</summary>
    public static CurlField CurlField(double frequency, uint seed = 0) => new(frequency, seed);

    /// <summary>沿确定性旋度场偏移，强度单位为逻辑像素。</summary>
    public static Deformer Displace(CurlField field, double strength)
    {
        ArgumentNullException.ThrowIfNull(field);
        return new(new DisplaceSpec(field, strength));
    }
}
