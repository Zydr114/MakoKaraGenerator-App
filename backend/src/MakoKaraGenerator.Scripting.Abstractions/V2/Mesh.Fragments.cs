using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

public static partial class Mesh
{
    /// <summary>按行优先切片。每片独占四个顶点并保留原表面 UV，变换采用画布坐标。省略透明度时保留原色。</summary>
    public static Mesh2D Fragments(Rect2 bounds, int columns, int rows, ImmutableArray<Affine2> transforms,
        ImmutableArray<double> opacities = default)
        => FragmentsPadded(bounds, bounds, columns, rows, transforms, opacities);

    /// <summary>按墨迹框切片，仅将最外侧的边延伸到采样框，保留框外描边、阴影或辉光。</summary>
    /// <remarks>
    /// 两框均为变换前的画布逻辑坐标。采样框必须包含非空墨迹框。UV 仍以墨迹框归一化，
    /// 外边可超出 0～1，实际捕获范围外采样透明。变换和可选透明度按行优先逐片指定。
    /// 两框相同时等价于 <see cref="Fragments"/>。
    /// </remarks>
    public static Mesh2D FragmentsPadded(Rect2 inkBounds, Rect2 sampleBounds, int columns, int rows,
        ImmutableArray<Affine2> transforms, ImmutableArray<double> opacities = default)
    {
        if (columns <= 0 || rows <= 0 || (long)columns * rows > Mesh2D.MaximumVertices / 4
            || inkBounds.Width <= 0 || inkBounds.Height <= 0)
            throw new ArgumentException("切片必须具有面积且总顶点数不超过上限。");
        if (sampleBounds.Left > inkBounds.Left || sampleBounds.Top > inkBounds.Top
            || sampleBounds.Right < inkBounds.Right || sampleBounds.Bottom < inkBounds.Bottom)
            throw new ArgumentException("采样框必须包含完整墨迹框。", nameof(sampleBounds));
        int count = columns * rows;
        if (transforms.IsDefault || transforms.Length != count || !opacities.IsDefault && opacities.Length != count)
            throw new ArgumentException("每个切片需要一个变换，可选透明度也须一一对应。");
        double u0 = (sampleBounds.Left - inkBounds.Left) / inkBounds.Width;
        double u1 = (sampleBounds.Right - inkBounds.Left) / inkBounds.Width;
        double v0 = (sampleBounds.Top - inkBounds.Top) / inkBounds.Height;
        double v1 = (sampleBounds.Bottom - inkBounds.Top) / inkBounds.Height;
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
                double u = col == 0 ? u0 : col == columns ? u1 : (double)col / columns;
                double v = row == 0 ? v0 : row == rows ? v1 : (double)row / rows;
                var p = transforms[i].Map(new(inkBounds.Left + u * inkBounds.Width, inkBounds.Top + v * inkBounds.Height));
                vertices.Add(new(new(p.X, p.Y), new(u, v), color));
            }
        }
        return new(vertices.MoveToImmutable(), indices.MoveToImmutable());
    }
}
