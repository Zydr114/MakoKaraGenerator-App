using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>仅当白色网格无缝、无重叠地覆盖整个源矩形并共享一个映射时，才可保留原生部件及框外装饰。</summary>
internal static class TextReplacementMesh
{
    internal static bool TryFullMapping(Mesh2D mesh, Rect2 source, out Affine2 mapping)
    {
        mapping = default;
        if (mesh.Indices.IsEmpty || source.Width <= 0 || source.Height <= 0) return false;
        Vector2? origin = null, horizontal = null, vertical = null;
        bool identity = true;
        foreach (var vertex in mesh.Vertices)
        {
            if (vertex.Color != ColorRgba.White || vertex.UV.X is < 0 or > 1 || vertex.UV.Y is < 0 or > 1) return false;
            if (vertex.UV is { X: 0, Y: 0 }) origin = vertex.Position;
            if (vertex.UV is { X: 1, Y: 0 }) horizontal = vertex.Position;
            if (vertex.UV is { X: 0, Y: 1 }) vertical = vertex.Position;
            identity &= Same(vertex.Position.X, source.Left + vertex.UV.X * source.Width)
                && Same(vertex.Position.Y, source.Top + vertex.UV.Y * source.Height);
        }
        if (origin is not { } o || horizontal is not { } x || vertical is not { } y) return false;
        if (!identity)
        {
            foreach (var vertex in mesh.Vertices)
                if (!Same(vertex.Position.X, o.X + (x.X - o.X) * vertex.UV.X + (y.X - o.X) * vertex.UV.Y)
                    || !Same(vertex.Position.Y, o.Y + (x.Y - o.Y) * vertex.UV.X + (y.Y - o.Y) * vertex.UV.Y)) return false;
        }

        // 统一三角形绕向。内部有向边必须两两抵消，余下边只落在单位矩形周界，面积恰好一层。
        // 仅比较面积会把「半张图重复两次」误判为完整覆盖；边键使用 UV，允许切片各自拥有顶点。
        Dictionary<(Vector2, Vector2), int> edges = [];
        double twiceArea = 0;
        for (int i = 0; i < mesh.Indices.Length; i += 3)
        {
            var a = mesh.Vertices[mesh.Indices[i]].UV;
            var b = mesh.Vertices[mesh.Indices[i + 1]].UV;
            var c = mesh.Vertices[mesh.Indices[i + 2]].UV;
            double area = (b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X);
            if (area == 0) return false;
            if (area < 0) (b, c) = (c, b);
            twiceArea += Math.Abs(area);
            Edge(a, b); Edge(b, c); Edge(c, a);
        }
        if (edges.Count != 0 || Math.Abs(twiceArea - 2) > 1e-9) return false;
        if (identity) { mapping = Affine2.Identity; return true; }
        double xx = (x.X - o.X) / source.Width, xy = (y.X - o.X) / source.Height;
        double yx = (x.Y - o.Y) / source.Width, yy = (y.Y - o.Y) / source.Height;
        double tx = o.X - xx * source.Left - xy * source.Top, ty = o.Y - yx * source.Left - yy * source.Top;
        if (!float.IsFinite((float)xx) || !float.IsFinite((float)xy) || !float.IsFinite((float)yx)
            || !float.IsFinite((float)yy) || !float.IsFinite((float)tx) || !float.IsFinite((float)ty)) return false;
        mapping = new(xx, yx, xy, yy, tx, ty);
        return mapping.TryInverse(out _);

        void Edge(Vector2 a, Vector2 b)
        {
            if (a.X == b.X && (a.X is 0 or 1) || a.Y == b.Y && (a.Y is 0 or 1)) return;
            bool forward = a.X < b.X || a.X == b.X && a.Y < b.Y;
            var key = forward ? (a, b) : (b, a);
            int count = edges.GetValueOrDefault(key) + (forward ? 1 : -1);
            if (count == 0) edges.Remove(key);
            else edges[key] = count;
        }

        static bool Same(double actual, double expected) => Math.Abs(actual - expected) <= 1e-12 * Math.Max(1, Math.Abs(expected));
    }
}
