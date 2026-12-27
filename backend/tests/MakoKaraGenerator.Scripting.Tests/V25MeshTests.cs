using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V25MeshTests
{
    [Fact]
    public void 几何索引约束及网格扇形和带孔圆环()
    {
        var grid = Mesh.Grid(new(10, 20, 70, 60), 3, 2);
        Assert.Equal(12, grid.Vertices.Length);
        Assert.Equal(36, grid.Indices.Length);
        Assert.Equal(new Vector2(70, 60), grid.Vertices[^1].Position);
        Assert.Equal(new Vector2(1, 1), grid.Vertices[^1].UV);
        Assert.Equal(2400, Area(grid));
        Assert.Equal(200, Area(Mesh.Circle(default, 10, 4)), 8);
        Assert.Equal(150, Area(Mesh.Ring(default, 5, 10, 4)), 8);
        Assert.Throws<ArgumentOutOfRangeException>(() => new Mesh2D(grid.Vertices, [0, 1, 12]));
        Assert.Throws<ArgumentException>(() => new Mesh2D(grid.Vertices, [0, 1, 2]));
        Assert.Throws<ArgumentException>(() => Mesh.Grid(new(0, 0, 1, 1), int.MaxValue, int.MaxValue));
    }

    [Fact]
    public void 丝带用弧长而非下标分配纹理坐标且拒绝折返()
    {
        var mesh = Mesh.Ribbon([new(0, 0), new(30, 0), new(30, 10)], 4);
        Assert.Equal(6, mesh.Vertices.Length);
        Assert.Equal(.75, mesh.Vertices[2].UV.X);
        Assert.Equal(28, mesh.Vertices[2].Position.X, 8);
        Assert.Equal(2, mesh.Vertices[2].Position.Y, 8);
        Assert.Equal(160, Area(mesh), 8);
        Assert.Throws<ArgumentException>(() => Mesh.Ribbon([default, default], 1));
        Assert.Throws<ArgumentException>(() => Mesh.Ribbon([default, new(2, 2), default], 1));
    }

    [Fact]
    public void 路径三角化区分同向嵌套与奇偶孔洞且切片首尾相接()
    {
        var shape = new Path2Builder().MoveTo(default).LineTo(new(10, 0)).LineTo(new(10, 10)).LineTo(new(0, 10)).Close()
            .MoveTo(new(2, 2)).LineTo(new(8, 2)).LineTo(new(8, 8)).LineTo(new(2, 8)).Close().Build();
        Assert.Equal(100, Area(Mesh.FromPath(shape)));
        Assert.Equal(64, Area(Mesh.FromPath(shape, fillRule: PathFillRule.EvenOdd)));
        var bounds = new Rect2(1, 2, 12, 16);
        var pieces = Slice.Grid(bounds, 3, 2);
        Assert.Equal(pieces[0].Right, pieces[1].Left);
        Assert.Equal(pieces[0].Bottom, pieces[3].Top);
        Assert.Equal(bounds.Bottom, Slice.Horizontal(bounds, 3)[^1].Bottom);
        Assert.Equal(bounds.Right, Slice.Vertical(bounds, 3)[^1].Right);
        Assert.All(Slice.Radial(new(4, 8), 20, 8), part => Assert.True(Assert.Single(part.Contours).IsClosed));
    }

    private static double Area(Mesh2D mesh)
    {
        double sum = 0;
        for (int i = 0; i < mesh.Indices.Length; i += 3)
        {
            var a = mesh.Vertices[mesh.Indices[i]].Position;
            var b = mesh.Vertices[mesh.Indices[i + 1]].Position;
            var c = mesh.Vertices[mesh.Indices[i + 2]].Position;
            sum += Math.Abs((b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X)) * .5;
        }
        return sum;
    }
}
