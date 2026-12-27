namespace MakoKaraGenerator.Scripting.V2;

/// <summary>缓动输入为 [0,1]，部分曲线允许过冲，向不透明度写入前须限幅。</summary>
public static class Ease
{
    /// <summary>二次渐入。</summary>
    public static double InQuad(double progress)
    {
        ColorRgba.Unit(progress);
        return progress * progress;
    }

    /// <summary>三次渐出，沿用 Curves.EaseOut 的定义。</summary>
    public static double OutCubic(double progress) => Curves.EaseOut(progress);

    /// <summary>指数渐入渐出。</summary>
    public static double InOutExpo(double progress)
    {
        ColorRgba.Unit(progress);
        if (progress is 0 or 1) return progress;
        return progress < .5 ? Math.Pow(2, 20 * progress - 10) / 2 : 1 - Math.Pow(2, 10 - 20 * progress) / 2;
    }

    /// <summary>三次退回渐出。</summary>
    public static double OutBack(double progress)
    {
        ColorRgba.Unit(progress);
        if (progress is 0 or 1) return progress;
        double t = progress - 1;
        return 1 + t * t * (2.70158 * t + 1.70158);
    }

    /// <summary>指数衰减弹性渐出。</summary>
    public static double Elastic(double progress)
    {
        ColorRgba.Unit(progress);
        if (progress is 0 or 1) return progress;
        return 1 - Math.Pow(2, -10 * progress) * Math.Cos(Math.Tau * progress / .3);
    }

    /// <summary>分段抛物线回弹渐出。</summary>
    public static double Bounce(double progress)
    {
        ColorRgba.Unit(progress);
        const double scale = 2.75;
        double t = progress * scale;
        return t switch
        {
            < 1 => t * t,
            < 2 => (t - 1.5) * (t - 1.5) + .75,
            < 2.5 => (t - 2.25) * (t - 2.25) + .9375,
            _ => (t - 2.625) * (t - 2.625) + .984375,
        };
    }

    /// <summary>沿 SDK 曲线同一套单调 X 求解规则采样，允许 Y 过冲。</summary>
    public static double CubicBezier(double progress, Point2 first, Point2 second)
        => new CurveValue.CubicBezier(first, second).Evaluate(progress);

    /// <summary>初速为零的欠阻尼弹簧，按末端幅值归一化。频率为整个窗口的振荡周期数。</summary>
    public static double Spring(double progress, double frequency = 2, double damping = 6)
    {
        ColorRgba.Unit(progress);
        Point2.Finite(frequency);
        Point2.Finite(damping);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(frequency);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(damping);
        double angular = Math.Tau * frequency;
        double Response(double t) => 1 - Math.Exp(-damping * t)
            * (Math.Cos(angular * t) + damping / angular * Math.Sin(angular * t));
        double result = Response(progress) / Response(1);
        Point2.Finite(result);
        return result;
    }
}

/// <summary>有限实数上的无状态插值、映射与周期函数。</summary>
[System.Diagnostics.CodeAnalysis.SuppressMessage("Naming", "CA1711", Justification = "MathEx 是 SDK 2.2 作者标准库约定的数学模块名称。")]
public static class MathEx
{
    /// <summary>线性插值，允许有限外推。</summary>
    public static double Lerp(double start, double end, double amount)
    {
        Point2.Finite(start);
        Point2.Finite(end);
        Point2.Finite(amount);
        double result = (1 - amount) * start + amount * end;
        Point2.Finite(result);
        return result;
    }

    /// <summary>非退化区间上的线性逆映射，不钳制。</summary>
    public static double InverseLerp(double start, double end, double value)
    {
        Point2.Finite(start);
        Point2.Finite(end);
        Point2.Finite(value);
        if (start == end) throw new ArgumentException("输入区间必须非零。", nameof(end));
        double span = end - start;
        double offset = value - start;
        double result = double.IsFinite(span) && double.IsFinite(offset) ? offset / span
            : (value * .5 - start * .5) / (end * .5 - start * .5);
        Point2.Finite(result);
        return result;
    }

    /// <summary>把数值从输入区间线性映射到目标区间，允许逆向与外推。</summary>
    public static double Remap(double value, double fromStart, double fromEnd, double toStart, double toEnd)
        => Lerp(toStart, toEnd, InverseLerp(fromStart, fromEnd, value));

    /// <summary>三次平滑阶跃，区间外保持端点。</summary>
    public static double SmoothStep(double start, double end, double value)
    {
        double t = Math.Clamp(InverseLerp(start, end, value), 0, 1);
        return t * t * (3 - 2 * t);
    }

    /// <summary>五次平滑阶跃，端点一阶和二阶导数为零。</summary>
    public static double SmootherStep(double start, double end, double value)
    {
        double t = Math.Clamp(InverseLerp(start, end, value), 0, 1);
        return t * t * t * (t * (t * 6 - 15) + 10);
    }

    /// <summary>折返到 [0,length]，周期为两倍长度。</summary>
    public static double PingPong(double value, double length = 1)
    {
        double t = Repeat(value, 2 * length);
        return t <= length ? t : 2 * length - t;
    }

    /// <summary>折回到 [0,period)，负值也沿同一周期延拓。</summary>
    public static double Repeat(double value, double period = 1)
    {
        Point2.Finite(value);
        Point2.Finite(period);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(period);
        double t = value % period;
        if (t < 0) t += period;
        return t == period ? 0 : t;
    }

    /// <summary>占空比在 [0,1]，周期前段为一，其余为零。</summary>
    public static double Pulse(double value, double period = 1, double dutyCycle = .5)
    {
        ColorRgba.Unit(dutyCycle);
        return Repeat(value, period) < dutyCycle * period ? 1 : 0;
    }
}
