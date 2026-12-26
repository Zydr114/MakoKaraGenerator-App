using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V2AuthorNoiseTests
{
    [Fact]
    public void 各类噪声按坐标和种子独立求值()
    {
        static double[] Sample(double x, uint seed)
        {
            const double y = -.73;
            var curl = Noise.Curl(x, y, seed);
            return [Noise.Value(x, y, seed), Noise.Perlin(x, y, seed), Noise.Simplex(x, y, seed),
                Noise.Fbm(x, y, 5, seed), curl.X, curl.Y, Noise.Voronoi(x, y, seed), Noise.Loop(x, seed)];
        }

        var expected = Enumerable.Range(0, 30).Select(i => Sample(i * .073, 99)).ToArray();
        for (int i = expected.Length - 1; i >= 0; i--)
        {
            var actual = Sample(i * .073, 99);
            Assert.Equal(expected[i], actual);
            Assert.All(actual, static value => Assert.True(double.IsFinite(value)));
            Assert.InRange(actual[0], 0, 1);
            Assert.InRange(actual[6], 0, Math.Sqrt(2));
        }
        var other = Sample(.073, 100);
        for (int i = 0; i < other.Length; i++) Assert.NotEqual(expected[1][i], other[i]);
    }

    [Fact]
    public void 格点边界连续循环相位闭合且层数受限()
    {
        Assert.Equal(0, Noise.Perlin(-2, 3));
        Assert.Equal(0, Noise.Simplex(0, 0));
        Assert.Equal(Noise.Perlin(.2, .4), Noise.Fbm(.2, .4, 1));
        Assert.Equal(Noise.Loop(-.25), Noise.Loop(.75));
        Assert.Equal(Noise.Loop(0), Noise.Loop(1));
        Assert.Equal(Noise.Value(-1 - 1e-8, .4), Noise.Value(-1 + 1e-8, .4), 6);
        Assert.Equal(Noise.Perlin(-1 - 1e-8, .4), Noise.Perlin(-1 + 1e-8, .4), 6);
        Assert.Equal(Noise.Simplex(-1 - 1e-8, .4), Noise.Simplex(-1 + 1e-8, .4), 6);
        Assert.Equal(Noise.Voronoi(-1 - 1e-8, .4), Noise.Voronoi(-1 + 1e-8, .4), 6);
        Assert.Throws<ArgumentOutOfRangeException>(() => Noise.Fbm(0, 0, 17));
        Assert.Throws<ArgumentOutOfRangeException>(() => Noise.Fbm(0, 0, 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => Noise.Simplex(double.NaN, 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => Noise.Perlin(0, double.PositiveInfinity));
        Assert.Throws<ArgumentOutOfRangeException>(() => Noise.Voronoi(int.MaxValue, 0));
    }
}
