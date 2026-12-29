using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    // 与排版结果共用生命周期；未查询的 run 不分配路径或查找表。测量帧可活得比设备久，
    // 因此回调只弱引用几何后端，冻结副本仍通过原装载的偏移和实际字体取得逻辑轮廓。
    private static Func<int, GlyphOutlineResult> ShapeSource(WeakReference<SkiaSceneGeometry> owner,
        ShapedLine shaped, Func<int, TextLayoutOptions> optionsAt, double originX, double baselineY)
    {
        Dictionary<int, GlyphOutlineResult>? cache = null;
        int remainingPoints = Path2Builder.MaximumSegments;
        return index =>
        {
            if (!owner.TryGetTarget(out var scene)) return default;
            lock (scene._synchronizationRoot)
            {
                if (scene._disposed) return default;
                if (cache is not null && cache.TryGetValue(index, out var value)) return value;
                var result = scene._layoutEngine.GetOutline(shaped, optionsAt(index), index, originX, baselineY);
                var points = result.Outline?.Contours.Sum(static c => c.Points.Length) ?? 1;
                if (points <= remainingPoints)
                {
                    (cache ??= []).Add(index, result);
                    remainingPoints -= points;
                }
                return result;
            }
        };
    }
}
