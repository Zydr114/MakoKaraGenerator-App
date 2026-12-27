using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V27ParticleLibraryTests
{
    [Fact]
    public void AnalyticPositionsDependOnlyOnBirthAndAge()
    {
        Point2 origin = new(4, 6);
        Vector2 velocity = new(10, -2);
        Assert.Equal(new(9, 5), Motion.Linear(origin, velocity, 500_000));
        Assert.Equal(new(9, 6), Motion.Gravity(origin, velocity, new(0, 8), 500_000));
        Assert.Equal(new(9, 5), Motion.Drag(origin, velocity, 0, 500_000));
        Assert.Equal(4 + 5 / Math.Log(2), Motion.Drag(origin, velocity, Math.Log(2), 1_000_000).X, 10);
        Assert.Equal(9, Motion.Orbit(origin, 3, 0, Math.PI, 500_000).Y, 10);
        Assert.Equal(10, Motion.Spiral(origin, 3, 0, Math.PI, 2, 500_000).Y, 10);
        Assert.Equal(new(7, 6), Motion.Radial(origin, 0, 6, 500_000));
        Assert.Equal(origin, Motion.Spring(origin, default, 1, 2, 0));
        Assert.Equal(-4 / Math.E, Motion.Spring(origin, default, 1, 2, 500_000).X, 10);
        var path = new Path2Builder().MoveTo(origin).LineTo(new(10, 6)).Build();
        Assert.Equal(new(7, 6), Motion.FollowPath(path, 5, -4, 500_000));
        Point2 before = Motion.CurlNoise(origin, 7, 1.3, 975_321, 9);
        Assert.Equal(origin, Motion.CurlNoise(origin, 7, 1.3, 0, 9));
        Assert.NotEqual(before, origin);
        Assert.Equal(before, Motion.CurlNoise(origin, 7, 1.3, 975_321, 9));
        Assert.Throws<ArgumentOutOfRangeException>(() => Motion.Linear(origin, velocity, -1));
        Assert.Throws<ArgumentOutOfRangeException>(() => Motion.Drag(origin, velocity, double.NaN, 0));
    }

    [Fact]
    public void TrailAndSpriteSamplesAreBoundedAndTimeBased()
    {
        ImmutableArray<ParticleTrailSample> samples =
            [new(123, new(2, 2)), new(8333, new(4, 6)), new(16666, new(9, 18))];
        Assert.Equal(new(3, 4), Trail.Sample(samples, 4228));
        Assert.Equal(new(4, 6), Trail.Sample(samples, 8333));
        Assert.Equal(new(9, 18), Trail.Sample(samples, long.MaxValue));
        Assert.Equal(new(1, 0, .2, .4), Trail.Fade(new(1, 0, .2, .8), .5));
        Assert.Equal(3, Trail.Taper(12, .25));
        Assert.Equal(1, SpriteSheet.FrameAtAge(900_000, 100_000, 4));
        Assert.Equal(3, SpriteSheet.FrameAtAge(long.MaxValue, 1, 4, false));
        Assert.Equal(3, SpriteSheet.FrameBySeed(uint.MaxValue, 4));
        Assert.Equal(0, SpriteSheet.FrameBySeed(0, 4));
        Assert.Throws<ArgumentException>(() => Trail.Sample([], 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => SpriteSheet.FrameAtAge(1, 0, 2));
        Assert.Throws<ArgumentOutOfRangeException>(() => SpriteSheet.FrameBySeed(0, -1));
    }
}
