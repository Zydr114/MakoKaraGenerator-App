using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class TextReplacementMeshTests
{
    private static readonly Rect2 Bounds = new(12.75, 41.25, 178.55, 93.125);

    [Fact]
    public void 恒等细分网格和独立切片均可保留原部件()
    {
        var grid = Mesh.Grid(Bounds, 7, 8);
        Assert.True(TextReplacementMesh.TryFullMapping(grid, Bounds, out var identity));
        Assert.Equal(Affine2.Identity, identity);
        var slices = new Mesh2D([.. grid.Indices.Select(i => grid.Vertices[i])], [.. Enumerable.Range(0, grid.Indices.Length)]);
        Assert.True(TextReplacementMesh.TryFullMapping(slices, Bounds, out var equivalent));
        Assert.Equal(Affine2.Identity, equivalent);
        var move = new Mesh2D([.. slices.Vertices.Select(v => v with
            { Position = new(350 - v.Position.Y, v.Position.X + 15) })], slices.Indices);
        Assert.True(TextReplacementMesh.TryFullMapping(move, Bounds, out var mapping));
        Assert.Equal(new Point2(343, 20), mapping.Map(new(5, 7)));
    }

    [Fact]
    public void 空网格局部镂空染色重叠及碎片不得回退原字()
    {
        var grid = Mesh.Grid(Bounds, 1, 1);
        Assert.False(TextReplacementMesh.TryFullMapping(new([], []), Bounds, out _));
        Assert.False(TextReplacementMesh.TryFullMapping(new(grid.Vertices, [0, 1, 2]), Bounds, out _));
        Assert.False(TextReplacementMesh.TryFullMapping(new(grid.Vertices, [0, 1, 2, 2, 1, 0]), Bounds, out _));
        Assert.False(TextReplacementMesh.TryFullMapping(Mesh.Grid(Bounds, 1, 1, new(1, 1, 1, .99)), Bounds, out _));
        var moved = grid.Vertices.SetItem(3, grid.Vertices[3] with { Position = new(170, 90) });
        Assert.False(TextReplacementMesh.TryFullMapping(new(moved, grid.Indices), Bounds, out _));
    }
}
