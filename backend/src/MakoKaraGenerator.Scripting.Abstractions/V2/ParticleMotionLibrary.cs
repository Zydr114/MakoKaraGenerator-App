namespace MakoKaraGenerator.Scripting.V2;

/// <summary>由出生条件和非负年龄直接求位置，距离为逻辑像素，速度按秒，角度为弧度。</summary>
public static class Motion
{
    /// <summary>匀速直线。</summary>
    public static Point2 Linear(Point2 origin, Vector2 velocity, long ageUs)
        => Gravity(origin, velocity, default, ageUs);

    /// <summary>恒定加速度的抛物线。</summary>
    public static Point2 Gravity(Point2 origin, Vector2 velocity, Vector2 acceleration, long ageUs)
    {
        double t = Seconds(ageUs);
        return new(origin.X + velocity.X * t + acceleration.X * t * t / 2,
            origin.Y + velocity.Y * t + acceleration.Y * t * t / 2);
    }

    /// <summary>线性阻力使初速度按 exp(-dragPerSecond × 秒) 衰减。</summary>
    public static Point2 Drag(Point2 origin, Vector2 velocity, double dragPerSecond, long ageUs)
    {
        Point2.Finite(dragPerSecond);
        ArgumentOutOfRangeException.ThrowIfNegative(dragPerSecond);
        double t = Seconds(ageUs);
        double factor = dragPerSecond * t < 1e-12 ? t : -double.ExpM1(-dragPerSecond * t) / dragPerSecond;
        return new(origin.X + velocity.X * factor, origin.Y + velocity.Y * factor);
    }

    /// <summary>以固定角速度和线性变化的半径运动。正角在画布上顺时针。</summary>
    public static Point2 Spiral(Point2 center, double radius, double angle, double angularSpeed, double radialSpeed, long ageUs)
    {
        double t = Seconds(ageUs);
        var (sin, cos) = Math.SinCos(angle + angularSpeed * t);
        double distance = radius + radialSpeed * t;
        return new(center.X + cos * distance, center.Y + sin * distance);
    }

    /// <summary>定半径绕行。</summary>
    public static Point2 Orbit(Point2 center, double radius, double angle, double angularSpeed, long ageUs)
        => Spiral(center, radius, angle, angularSpeed, 0, ageUs);

    /// <summary>从中心按给定角度和速度直线发散。</summary>
    public static Point2 Radial(Point2 center, double angle, double speed, long ageUs)
        => Spiral(center, 0, angle, 0, speed, ageUs);

    /// <summary>零初速欠阻尼弹簧。频率是衰减后每秒周期数，衰减系数非负。</summary>
    public static Point2 Spring(Point2 origin, Point2 target, double frequencyHz, double decayPerSecond, long ageUs)
    {
        Point2.Finite(frequencyHz);
        Point2.Finite(decayPerSecond);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(frequencyHz);
        ArgumentOutOfRangeException.ThrowIfNegative(decayPerSecond);
        double t = Seconds(ageUs);
        if (ageUs == 0) return origin;
        double omega = Math.Tau * frequencyHz;
        var (sin, cos) = Math.SinCos(omega * t);
        double weight = Math.Exp(-decayPerSecond * t) * (cos + sin / omega * decayPerSecond);
        return new(target.X + (origin.X - target.X) * weight, target.Y + (origin.Y - target.Y) * weight);
    }

    /// <summary>沿弧长以固定速度移动，允许负速度，超出路径的距离钳制到端点。</summary>
    public static Point2 FollowPath(Path2 path, double startDistance, double speed, long ageUs)
    {
        ArgumentNullException.ThrowIfNull(path);
        return path.SampleByLength(startDistance + speed * Seconds(ageUs)).Position;
    }

    /// <summary>在出生位置取确定性旋度噪声的时间差，出生位移为零，不作逐帧积分。</summary>
    public static Point2 CurlNoise(Point2 origin, double amplitude, double frequency, long ageUs, uint seed = 0)
    {
        double t = Seconds(ageUs);
        double x = origin.X / 100, y = origin.Y / 100;
        var start = Noise.Curl(x, y, seed);
        var current = Noise.Curl(x + t * frequency, y, seed);
        return new(origin.X + amplitude * (current.X - start.X), origin.Y + amplitude * (current.Y - start.Y));
    }

    private static double Seconds(long ageUs)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(ageUs);
        return ageUs / 1_000_000d;
    }
}

/// <summary>现有精灵图的零基帧号选择，不持有图像或其他可变资源。</summary>
public static class SpriteSheet
{
    /// <summary>按整微秒帧时长选择当前格，非循环时停在末格。</summary>
    public static int FrameAtAge(long ageUs, long frameDurationUs, int frameCount, bool loop = true)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(ageUs);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(frameDurationUs);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(frameCount);
        long frame = ageUs / frameDurationUs;
        return (int)(loop ? frame % frameCount : Math.Min(frame, frameCount - 1));
    }

    /// <summary>按确定性随机流提供的 32 位样本选择一格。</summary>
    public static int FrameBySeed(uint seed, int frameCount)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(frameCount);
        return (int)(((ulong)seed * (uint)frameCount) >> 32);
    }
}
