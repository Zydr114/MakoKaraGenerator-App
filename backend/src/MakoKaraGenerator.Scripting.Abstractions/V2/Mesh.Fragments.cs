using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

public static partial class Mesh
{
    /// <summary>按行优先切片。每片独占四个顶点并保留原表面 UV，变换采用画布坐标。省略透明度时保留原色。</summary>
    public static Mesh2D Fragments(Rect2 bounds, int columns, int rows, ImmutableArray<Affine2> transforms,
        ImmutableArray<double> opacities = default)
    {
        if (columns <= 0 || rows <= 0 || (long)columns * rows > Mesh2D.MaximumVertices / 4
            || bounds.Width <= 0 || bounds.Height <= 0)
            throw new ArgumentException("切片必须具有面积且总顶点数不超过上限。");
        int count = columns * rows;
        if (transforms.IsDefault || transforms.Length != count || !opacities.IsDefault && opacities.Length != count)
            throw new ArgumentException("每个切片需要一个变换，可选透明度也须一一对应。");
        var vertices = ImmutableArray.CreateBuilder<Vertex2>(count * 4);
        var indices = ImmutableArray.CreateBuilder<int>(count * 6);
        for (int i = 0; i < count; i++)
        {
            int x = i % columns, y = i / columns, start = vertices.Count;
            var color = opacities.IsDefault ? ColorRgba.White : new ColorRgba(1, 1, 1, opacities[i]);
            Add(x, y); Add(x + 1, y); Add(x + 1, y + 1); Add(x, y + 1);
            Quad(indices, start, start + 1, start + 2, start + 3);

            void Add(int col, int row)
            {
                double u = (double)col / columns, v = (double)row / rows;
                var p = transforms[i].Map(new(bounds.Left + u * bounds.Width, bounds.Top + v * bounds.Height));
                vertices.Add(new(new(p.X, p.Y), new(u, v), color));
            }
        }
        return new(vertices.MoveToImmutable(), indices.MoveToImmutable());
    }
}
