namespace MakoKaraGenerator.Core.Projects;

/// <summary>使用 D65 白点的 OKLCH 感知色坐标，透明度独立于色彩运算。</summary>
/// <param name="Lightness">感知明度，输出时夹取到 [0, 1]。</param>
/// <param name="Chroma">彩度，输出时沿固定明度和色相收缩到 sRGB 色域。</param>
/// <param name="HueDegrees">色相角，单位为度。</param>
/// <param name="Alpha">归一化透明度。</param>
public readonly record struct OklchColor(double Lightness, double Chroma, double HueDegrees, double Alpha = 1d)
{
    /// <summary>将普通 sRGB 字节颜色转换为 OKLCH。</summary>
    public static OklchColor FromRgba(RgbaColor color)
    {
        var (lightness, a, b) = ToLab(color);
        return FromLab(lightness, a, b, color.Alpha / 255d);
    }

    /// <summary>保持明度与色相映射到 sRGB 色域，并量化为 RGBA 字节。</summary>
    public RgbaColor ToRgba()
    {
        double lightness = Unit(Lightness);
        double chroma = Math.Clamp(Finite(Chroma), 0, 3);
        var ray = new GamutRay(lightness, Finite(HueDegrees));
        byte alpha = Byte(Unit(Alpha));
        if (lightness is 0 or 1)
        {
            return (lightness == 0 ? RgbaColor.Black : RgbaColor.White) with { Alpha = alpha };
        }

        var rgb = ray.Rgb(chroma);
        if (!ray.Contains(rgb))
        {
            rgb = ray.Rgb(ray.Maximum(chroma));
        }

        return new(Byte(Encode(rgb.R)), Byte(Encode(rgb.G)), Byte(Encode(rgb.B)), alpha);
    }

    /// <summary>求指定明度和色相在 sRGB 色域内的最大彩度。黑、白及明度越界时返回零。</summary>
    public static double MaxChromaInSrgb(double lightness, double hueDegrees)
    {
        Finite(lightness);
        Finite(hueDegrees);
        // sRGB 内三个 LMS 立方根均在 [0,1]，由 OKLab 矩阵可得彩度小于 3。
        if (lightness is <= 0 or >= 1) return 0;
        // 暗部只有通道下界起作用。逆变换对 (L,C) 为三次齐次函数，
        // 在 L=1/8 求边界并同比缩放，极小明度下也能保留彩度的相对精度。
        if (lightness < 0.125) return new GamutRay(0.125, hueDegrees).Maximum(3) * (8 * lightness);
        return new GamutRay(lightness, hueDegrees).Maximum(3);
    }

    /// <summary>旋转色相，无彩色保持原值。</summary>
    public static RgbaColor ShiftHue(RgbaColor color, double degrees)
    {
        Finite(degrees);
        var lab = FromRgba(color);
        return lab.Chroma < 1e-6 ? color : (lab with { HueDegrees = lab.HueDegrees + degrees % 360 }).ToRgba();
    }

    /// <summary>按距白色的剩余明度比例提亮。</summary>
    public static RgbaColor Lighten(RgbaColor color, double amount)
    {
        var lab = FromRgba(color);
        return (lab with { Lightness = lab.Lightness + (1 - lab.Lightness) * Unit(amount) }).ToRgba();
    }

    /// <summary>按距黑色的剩余明度比例压暗。</summary>
    public static RgbaColor Darken(RgbaColor color, double amount)
    {
        var lab = FromRgba(color);
        return (lab with { Lightness = lab.Lightness * (1 - Unit(amount)) }).ToRgba();
    }

    /// <summary>设置归一化明度。</summary>
    public static RgbaColor SetLightness(RgbaColor color, double lightness) =>
        (FromRgba(color) with { Lightness = Unit(lightness) }).ToRgba();

    /// <summary>按距 sRGB 边界的剩余彩度比例增艳，接近无彩色时保留原色。</summary>
    public static RgbaColor Saturate(RgbaColor color, double amount)
    {
        double t = Unit(amount);
        var lab = FromRgba(color);
        if (lab.Chroma < 1e-5 || t == 0)
        {
            return color;
        }

        double remaining = Math.Max(0, MaxChromaInSrgb(lab.Lightness, lab.HueDegrees) - lab.Chroma);
        return (lab with { Chroma = lab.Chroma + remaining * t }).ToRgba();
    }

    /// <summary>按当前彩度的比例去色。</summary>
    public static RgbaColor Desaturate(RgbaColor color, double amount)
    {
        var lab = FromRgba(color);
        return (lab with { Chroma = lab.Chroma * (1 - Unit(amount)) }).ToRgba();
    }

    /// <summary>设置归一化透明度并舍入到最近字节。</summary>
    public static RgbaColor WithAlpha(RgbaColor color, double alpha) => color with { Alpha = Byte(Unit(alpha)) };

    /// <summary>乘以透明度系数，并把结果夹取到合法范围。</summary>
    public static RgbaColor ScaleAlpha(RgbaColor color, double factor) =>
        color with { Alpha = Byte(color.Alpha / 255d * Finite(factor)) };

    /// <summary>沿最短色相路径混色，近无彩色端点沿用另一端色相。</summary>
    public static RgbaColor MixOklch(RgbaColor left, RgbaColor right, double t)
    {
        t = Unit(t);
        if (t == 0) return left;
        if (t == 1) return right;
        var start = FromRgba(left);
        var end = FromRgba(right);
        double from = start.Chroma < 1e-4 ? end.HueDegrees : start.HueDegrees;
        double to = end.Chroma < 1e-4 ? from : end.HueDegrees;
        double delta = NormalizeHue(to - from);
        if (delta > 180) delta -= 360;
        return new OklchColor(start.Lightness + (end.Lightness - start.Lightness) * t,
            start.Chroma + (end.Chroma - start.Chroma) * t, from + delta * t,
            start.Alpha + (end.Alpha - start.Alpha) * t).ToRgba();
    }

    /// <summary>对非空颜色序列取 OKLab 坐标与透明度的算术均值。</summary>
    public static RgbaColor MixAllOklab(ReadOnlySpan<RgbaColor> colors)
    {
        if (colors.IsEmpty) throw new ArgumentException("混色至少需要一种颜色。", nameof(colors));
        double lightness = 0, a = 0, b = 0, alpha = 0;
        foreach (var color in colors)
        {
            var sample = ToLab(color);
            lightness += sample.L;
            a += sample.A;
            b += sample.B;
            alpha += color.Alpha;
        }

        int count = colors.Length;
        return FromLab(lightness / count, a / count, b / count, alpha / (255d * count)).ToRgba();
    }

    /// <summary>按 WCAG 2.x 计算 sRGB 相对亮度，忽略透明度。</summary>
    public static double RelativeLuminance(RgbaColor color) =>
        0.2126 * Decode(color.Red) + 0.7152 * Decode(color.Green) + 0.0722 * Decode(color.Blue);

    /// <summary>返回 WCAG 亮度对比度更高的候选色，平局取 dark。</summary>
    public static RgbaColor ContrastColor(RgbaColor color, RgbaColor dark, RgbaColor light)
    {
        double reference = RelativeLuminance(color);
        double Ratio(RgbaColor candidate)
        {
            double value = RelativeLuminance(candidate);
            return (Math.Max(reference, value) + 0.05) / (Math.Min(reference, value) + 0.05);
        }
        return Ratio(dark) >= Ratio(light) ? dark : light;
    }

    private static double Finite(double value, [System.Runtime.CompilerServices.CallerArgumentExpression(nameof(value))] string? name = null) =>
        double.IsFinite(value) ? value : throw new ArgumentOutOfRangeException(name, "色彩参数必须为有限数。");
    private static double Unit(double value) => Math.Clamp(Finite(value), 0, 1);
    private static byte Byte(double value) => (byte)Math.Round(Math.Clamp(value, 0, 1) * 255);
    private static double NormalizeHue(double degrees)
    {
        double remainder = degrees % 360;
        return remainder < 0 ? remainder + 360 : remainder;
    }

    private static double Decode(byte channel)
    {
        double value = channel / 255d;
        return value <= 0.04045 ? value / 12.92 : Math.Pow((value + 0.055) / 1.055, 2.4);
    }
    private static double Encode(double value) =>
        value <= 0.0031308 ? value * 12.92 : 1.055 * Math.Pow(value, 1 / 2.4) - 0.055;

    private static OklchColor FromLab(double lightness, double a, double b, double alpha) =>
        new(lightness, Math.Sqrt(a * a + b * b), NormalizeHue(Math.Atan2(b, a) * 180 / Math.PI), alpha);

    private static (double L, double A, double B) ToLab(RgbaColor color)
    {
        // Ottosson 的逆变换矩阵取逆后保留 double 精度，避免饱和原色往返时跨过色域边界。
        double r = Decode(color.Red), g = Decode(color.Green), b = Decode(color.Blue);
        double l = Math.Cbrt(0.4122214708018042 * r + 0.5363325363454301 * g + 0.0514459928527658 * b);
        double m = Math.Cbrt(0.2119034982505859 * r + 0.6806995451361226 * g + 0.1073969566132915 * b);
        double s = Math.Cbrt(0.0883024618887421 * r + 0.2817188376235318 * g + 0.6299787004877260 * b);
        return (0.2104542682745814 * l + 0.7936177747300267 * m - 0.0040720430046080 * s,
            1.9779985323885083 * l - 2.428592241936286 * m + 0.450593709547778 * s,
            0.0259040424876582 * l + 0.7827717124269178 * m - 0.808675754914576 * s);
    }

    private readonly struct GamutRay
    {
        private readonly double _lightness, _l, _m, _s;
        private readonly double _lower;

        internal GamutRay(double lightness, double degrees)
        {
            _lightness = lightness;
            // 三次多项式在原色边界附近存在相消，仅允许 double 舍入量级的误差。
            _lower = -6.4e-14 * lightness * lightness * lightness;
            var (sin, cos) = Math.SinCos(NormalizeHue(degrees) * Math.PI / 180);
            _l = 0.3963377774 * cos + 0.2158037573 * sin;
            _m = -0.1055613458 * cos - 0.0638541728 * sin;
            _s = -0.0894841775 * cos - 1.2914855480 * sin;
        }

        private static double Cube(double x) => x * x * x;
        private static (double R, double G, double B) Linear(double l, double m, double s) =>
            (4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);

        internal (double R, double G, double B) Rgb(double c) =>
            Linear(Cube(_lightness + _l * c), Cube(_lightness + _m * c), Cube(_lightness + _s * c));

        private bool Legal(double channel) => channel >= _lower && channel <= 1 + 4e-15;
        internal bool Contains((double R, double G, double B) rgb) => Legal(rgb.R) && Legal(rgb.G) && Legal(rgb.B);

        internal double Maximum(double upper)
        {
            // 蓝色附近的等色相射线可能再次进入色域。沿三个通道的极值分段，
            // 从高彩度向低彩度求各单调区间与 RGB 立方体的交集。
            Span<double> cuts = stackalloc double[8];
            cuts[0] = 0;
            cuts[1] = upper;
            int count = 2;
            var quadratic = Linear(Cube(_l), Cube(_m), Cube(_s));
            var linear = Linear(_l * _l, _m * _m, _s * _s);
            var constant = Linear(_l, _m, _s);
            AddExtrema(quadratic.R, linear.R, constant.R, cuts, ref count);
            AddExtrema(quadratic.G, linear.G, constant.G, cuts, ref count);
            AddExtrema(quadratic.B, linear.B, constant.B, cuts, ref count);
            cuts[..count].Sort();
            for (int i = count - 1; i > 0; i--)
            {
                double lo = cuts[i - 1], hi = cuts[i];
                if (ClipChannel(0, ref lo, ref hi) && ClipChannel(1, ref lo, ref hi) && ClipChannel(2, ref lo, ref hi))
                    return hi;
            }
            return 0;
        }

        private void AddExtrema(double a, double b, double c, Span<double> cuts, ref int count)
        {
            // 令 x = C/L，通道导数的零点满足 a*x² + 2*b*x + c = 0。
            double discriminant = b * b - a * c;
            if (discriminant <= 0) return;
            double q = -b - Math.CopySign(Math.Sqrt(discriminant), b);
            AddCut(_lightness * (c / q), cuts, ref count);
            if (a != 0) AddCut(_lightness * (q / a), cuts, ref count);
        }

        private static void AddCut(double cut, Span<double> cuts, ref int count)
        {
            if (cut > 0 && cut < cuts[1]) cuts[count++] = cut;
        }

        private double Channel(int channel, double c)
        {
            var rgb = Rgb(c);
            return channel switch { 0 => rgb.R, 1 => rgb.G, _ => rgb.B };
        }

        private bool ClipChannel(int channel, ref double lo, ref double hi)
        {
            double left = Channel(channel, lo), right = Channel(channel, hi);
            const double top = 1 + 4e-15;
            if (Math.Max(left, right) < _lower || Math.Min(left, right) > top) return false;
            if (!Legal(left)) lo = Boundary(channel, lo, hi, left < _lower);
            if (!Legal(right)) hi = Boundary(channel, hi, lo, right < _lower);
            return lo <= hi;
        }

        private double Boundary(int channel, double outside, double inside, bool below)
        {
            for (int i = 0; i < 64; i++)
            {
                double mid = (inside + outside) / 2;
                if (mid == inside || mid == outside) break;
                double value = Channel(channel, mid);
                if (below ? value < _lower : value > 1 + 4e-15) outside = mid;
                else inside = mid;
            }
            return inside;
        }
    }
}
