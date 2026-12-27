using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class MeshFragmentsPaddedTests
{
    private static readonly Rect2 Ink = new(10, 20, 90, 60);
    private static readonly Rect2 Sample = new(-10, 15, 130, 70);

    [Fact]
    public void OnlyOuterEdgesExtendAndEachSliceMapsItsOwnPaddedCorners()
    {
        ImmutableArray<Affine2> moves =
            [Affine2.Identity, Affine2.Translation(3, 4), Affine2.Identity, Affine2.ScaleAt(2, Ink.Center)];
        var slices = Mesh.FragmentsPadded(Ink, Sample, 2, 2, moves, [1, .25, .5, .75]);
        Assert.Equal(16, slices.Vertices.Length);
        Assert.Equal(24, slices.Indices.Length);
        var vertices = slices.Vertices;
        Assert.Equal(new Vector2(-10, 15), vertices[0].Position);
        Assert.Equal(new Vector2(-.25, -.125), vertices[0].UV);
        Assert.Equal(new Vector2(133, 19), vertices[5].Position);
        Assert.Equal(new Vector2(1.5, -.125), vertices[5].UV);
        Assert.Equal(new Vector2(210, 100), vertices[14].Position);
        Assert.Equal(new Vector2(1.5, 1.25), vertices[14].UV);
        Assert.Equal(new ColorRgba(1, 1, 1, .75), vertices[14].Color);

        // Four independent vertices still sample exactly the same ink center.
        foreach (int i in new[] { 2, 7, 9, 12 }) Assert.Equal(new Vector2(.5, .5), vertices[i].UV);
        Assert.Equal(new Vector2(50, 40), vertices[2].Position);
        Assert.Equal(new Vector2(53, 44), vertices[7].Position);
        Assert.Equal(vertices[1].UV, vertices[4].UV);
        Assert.Equal(vertices[3].UV, vertices[8].UV);
    }

    [Fact]
    public void EqualBoundsKeepTheOriginalGridAndSingleSliceCanPadOneSide()
    {
        ImmutableArray<Affine2> moves = [Affine2.Identity, Affine2.Identity, Affine2.Identity];
        Rect2 fractional = new(.1, -7.92, 200.4, 68.73);
        var unpadded = Mesh.FragmentsPadded(fractional, fractional, 3, 1, moves);
        Assert.Equal(12, unpadded.Vertices.Length);
        Assert.Equal(18, unpadded.Indices.Length);
        Assert.Equal(new Vector2(fractional.Left, fractional.Top), unpadded.Vertices[0].Position);
        Assert.Equal(unpadded.Vertices[1], unpadded.Vertices[4]);
        Assert.Equal(new Vector2(0, 0), unpadded.Vertices[0].UV);
        Assert.Equal(new Vector2(1d / 3, 1), unpadded.Vertices[2].UV);
        Assert.Equal(new Vector2(1, 1), unpadded.Vertices[10].UV);

        var one = Mesh.FragmentsPadded(Ink, new(10, 20, 90, 70), 1, 1, [Affine2.Identity]);
        Assert.Equal(new Vector2(0, 0), one.Vertices[0].UV);
        Assert.Equal(new Vector2(1, 1.25), one.Vertices[2].UV);
        Assert.Equal(new Vector2(90, 70), one.Vertices[2].Position);
        Assert.Equal(ColorRgba.White, one.Vertices[2].Color);
    }

    [Fact]
    public void RejectsClippedInkAndInvalidOrUnrepresentableMeshes()
    {
        foreach (var clipped in new Rect2[] { new(11, 20, 90, 60), new(10, 21, 90, 60), new(10, 20, 89, 60), new(10, 20, 90, 59) })
            Assert.Throws<ArgumentException>("sampleBounds", () => Mesh.FragmentsPadded(Ink, clipped, 1, 1, [Affine2.Identity]));
        Assert.Throws<ArgumentException>(() => Mesh.FragmentsPadded(new(10, 20, 10, 60), Sample, 1, 1, [Affine2.Identity]));
        Assert.Throws<ArgumentException>(() => Mesh.FragmentsPadded(Ink, Sample, int.MaxValue, int.MaxValue, []));
        Assert.Throws<ArgumentException>(() => Mesh.FragmentsPadded(Ink, Sample, 1, 1, default));
        Assert.Throws<ArgumentException>(() => Mesh.FragmentsPadded(Ink, Sample, 2, 1, [Affine2.Identity]));
        Assert.Throws<ArgumentException>(() => Mesh.FragmentsPadded(Ink, Sample, 1, 1, [Affine2.Identity], []));
        Assert.ThrowsAny<ArgumentException>(() => Mesh.FragmentsPadded(Ink, Sample, 1, 1, [Affine2.Identity], [double.NaN]));
        Assert.Throws<ArgumentException>(() => Mesh.FragmentsPadded(Ink, Sample, 1, 1, [default]));
        Assert.Throws<ArgumentException>(() => Mesh.FragmentsPadded(new(0, 0, 1e-40, 1), new(0, 0, 1, 1), 1, 1, [Affine2.Identity]));
    }
}
