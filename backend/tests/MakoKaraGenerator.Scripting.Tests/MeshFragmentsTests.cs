using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class MeshFragmentsTests
{
    [Fact]
    public void AdjacentSlicesPreserveTheSameTexelAndCanMoveIndependently()
    {
        Rect2 bounds = new(2, 3, 29, 20);
        var mesh = Mesh.FragmentsPadded(bounds, bounds, 3, 1, [Affine2.Identity, Affine2.Identity, Affine2.Translation(5, 6)], [1, 1, .5]);
        Assert.Equal(12, mesh.Vertices.Length);
        Assert.Equal(18, mesh.Indices.Length);
        Assert.Equal(mesh.Vertices[1], mesh.Vertices[4]);
        Assert.Equal(mesh.Vertices[5].UV, mesh.Vertices[8].UV);
        Assert.Equal(mesh.Vertices[5].Position.X + 5, mesh.Vertices[8].Position.X);
        Assert.Equal(new ColorRgba(1, 1, 1, .5), mesh.Vertices[8].Color);
        Assert.Equal(new Vector2(1, 1), mesh.Vertices[10].UV);
    }

    [Fact]
    public void FragmentCountsAndAlphaAreCheckedBeforeDrawing()
    {
        Rect2 bounds = new(0, 0, 1, 1);
        Assert.Throws<ArgumentException>(() => Mesh.FragmentsPadded(bounds, bounds, int.MaxValue, int.MaxValue, []));
        Assert.Throws<ArgumentException>(() => Mesh.FragmentsPadded(bounds, bounds, 2, 1, [Affine2.Identity]));
        Assert.Throws<ArgumentException>(() => Mesh.FragmentsPadded(bounds, bounds, 1, 1, [Affine2.Identity], []));
        Assert.ThrowsAny<ArgumentException>(() => Mesh.FragmentsPadded(bounds, bounds, 1, 1, [Affine2.Identity], [double.NaN]));
    }
}
