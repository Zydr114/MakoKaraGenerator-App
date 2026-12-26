namespace MakoKaraGenerator.Scripting.V2;

/// <summary>二维确定性噪声。可用 frame.Random.GetUInt32 获取实例种子。各层坐标绝对值上限 10 亿。</summary>
public static class Noise
{
    /// <summary>格点随机值经五次平滑插值，范围 [0,1]。</summary>
    public static double Value(double x, double y, uint seed = 0)
    {
        Validate(x, y);
        int i = Floor(x), j = Floor(y);
        double u = Fade(x - i), v = Fade(y - j);
        return Mix(Mix(Unit(i, j, seed), Unit(i + 1, j, seed), u),
            Mix(Unit(i, j + 1, seed), Unit(i + 1, j + 1, seed), u), v);
    }

    /// <summary>二维梯度噪声，整数格点为零。</summary>
    public static double Perlin(double x, double y, uint seed = 0)
    {
        Validate(x, y);
        int i = Floor(x), j = Floor(y);
        double a = x - i, b = y - j, u = Fade(a), v = Fade(b);
        return Mix(Mix(Dot(i, j, a, b, seed), Dot(i + 1, j, a - 1, b, seed), u),
            Mix(Dot(i, j + 1, a, b - 1, seed), Dot(i + 1, j + 1, a - 1, b - 1, seed), u), v);
    }

    /// <summary>等边三角格上的二维单纯形噪声。</summary>
    public static double Simplex(double x, double y, uint seed = 0)
    {
        Validate(x, y);
        const double skew = .3660254037844386, unskew = .21132486540518713;
        double s = (x + y) * skew;
        int i = Floor(x + s), j = Floor(y + s);
        double t = ((double)i + j) * unskew;
        double a = x - i + t, b = y - j + t;
        int di = a > b ? 1 : 0, dj = 1 - di;
        return 70 * (Corner(i, j, a, b, seed)
            + Corner(i + di, j + dj, a - di + unskew, b - dj + unskew, seed)
            + Corner(i + 1, j + 1, a - 1 + 2 * unskew, b - 1 + 2 * unskew, seed));
    }

    private static double Corner(int i, int j, double a, double b, uint seed)
    {
        double w = .5 - a * a - b * b;
        if (w <= 0) return 0;
        return w * w * w * w * Dot(i, j, a, b, seed);
    }

    /// <summary>归一化分形叠加，每层频率加倍、振幅减半，限 1 至 16 层。</summary>
    public static double Fbm(double x, double y, int octaves = 4, uint seed = 0)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(octaves, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(octaves, 16);
        double sum = 0, weight = 1, total = 0;
        for (int i = 0; i < octaves; i++)
        {
            sum += weight * Perlin(x, y, unchecked(seed + (uint)i));
            total += weight;
            weight *= .5;
            x *= 2;
            y *= 2;
        }
        return sum / total;
    }

    /// <summary>以固定步长中心差分计算二维旋度 (∂f/∂y, −∂f/∂x)。</summary>
    public static Vector2 Curl(double x, double y, uint seed = 0)
    {
        const double h = 1d / 1024;
        return new Vector2((Perlin(x, y + h, seed) - Perlin(x, y - h, seed)) / (2 * h),
            (Perlin(x - h, y, seed) - Perlin(x + h, y, seed)) / (2 * h));
    }

    /// <summary>每个单元格一个随机点，返回最近点的欧氏距离。</summary>
    public static double Voronoi(double x, double y, uint seed = 0)
    {
        Validate(x, y);
        int i = Floor(x), j = Floor(y);
        double best = 2; // 本格最远为 √2，两格以外的点不可能更近。
        for (int row = j - 2; row <= j + 2; row++)
        {
            for (int col = i - 2; col <= i + 2; col++)
            {
                double dx = col - x + Unit(col, row, seed);
                double dy = row - y + Unit(col, row, seed ^ 0x9E3779B9u);
                best = Math.Min(best, dx * dx + dy * dy);
            }
        }
        return Math.Sqrt(best);
    }

    /// <summary>沿单位圆循环采样 Perlin 噪声，phase 每增加一圈回到原值。</summary>
    public static double Loop(double phase, uint seed = 0)
    {
        double angle = Math.Tau * MathEx.Repeat(phase);
        return Perlin(Math.Cos(angle), Math.Sin(angle), seed);
    }

    private static void Validate(double x, double y)
    {
        // 给三角格斜切后的整数格点、邻域和偏移保留余量。
        if (!(Math.Abs(x) <= 1e9)) throw new ArgumentOutOfRangeException(nameof(x));
        if (!(Math.Abs(y) <= 1e9)) throw new ArgumentOutOfRangeException(nameof(y));
    }

    private static int Floor(double t) => (int)Math.Floor(t);
    private static double Fade(double t) => t * t * t * (t * (t * 6 - 15) + 10);
    private static double Mix(double a, double b, double t) => a + t * (b - a);
    private static double Unit(int i, int j, uint seed) => Lattice(i, j, seed) / 4294967296d;

    private static double Dot(int i, int j, double x, double y, uint seed)
    {
        const double diagonal = .7071067811865476;
        return (Lattice(i, j, seed) & 7) switch
        {
            0 => x, 1 => -x, 2 => y, 3 => -y,
            4 => (x + y) * diagonal, 5 => (x - y) * diagonal,
            6 => (y - x) * diagonal, _ => (-x - y) * diagonal,
        };
    }

    // 固定无符号运算，格点不依赖进程随机盐、可变表或调用次序。
    private static uint Lattice(int i, int j, uint seed)
    {
        unchecked
        {
            uint value = (seed + 0x9E3779B9u) ^ ((uint)i * 0x85EBCA6Bu);
            value = System.Numerics.BitOperations.RotateLeft(value, 13) ^ ((uint)j * 0xC2B2AE35u);
            value = (value ^ (value >> 16)) * 0x7FEB352Du;
            value = (value ^ (value >> 15)) * 0x846CA68Bu;
            return value ^ (value >> 16);
        }
    }
}
