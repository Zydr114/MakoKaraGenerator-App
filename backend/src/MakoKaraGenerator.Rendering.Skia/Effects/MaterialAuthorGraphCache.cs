using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>同一行／标记绘制期间至多保留一张无输入作者图或背景模糊中间图，真实预留在预算压力下可被驱逐。</summary>
internal sealed class MaterialAuthorGraphCache(ImageSurfaceBudgetFrame resources) : IDisposable
{
    private const long MaximumRetainedBytes = 16 * 1024 * 1024;
    private CompiledImageGraph? _graph;
    private ImageGraphResult? _result;
    private IDisposable? _reclaim;
    private bool _disposed;

    // 只缓存直接读取同一份不可变背景的 Blur。图和节点固定边界采样与输出类型，
    // 源包装固定输入像素、坐标映射和色彩空间。保留对象身份，不比较可复用的 native 句柄。
    internal readonly record struct BlurKey(CompiledImageGraph Graph, string Node, SkiaGraphSurface Source,
        GraphRect Shape, double DensityX, double DensityY, double Sigma);
    private BlurKey _blurKey;
    private SkiaGraphSurface? _blur;

    internal SkiaGraphSurface? TakeBlur(BlurKey key, ImageSurfaceBudgetFrame frame)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (!ReferenceEquals(frame, resources) || _blur is null || _blurKey != key) return null;
        var output = _blur;
        _blur = null; _blurKey = default;
        _reclaim?.Dispose(); _reclaim = null;
        return output;
    }

    internal bool TryStoreBlur(BlurKey key, SkiaGraphSurface output, ImageSurfaceBudgetFrame frame)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (!ReferenceEquals(frame, resources) || !Fits(output)) return false;
        Clear();
        _reclaim = resources.RegisterReclaimable(output.Image.Handle, Clear);
        _blur = output; _blurKey = key;
        return true;
    }

    private static bool Fits(SkiaGraphSurface surface)
        => checked((long)surface.Image.Width * surface.Image.Height * surface.Image.Info.BytesPerPixel) <= MaximumRetainedBytes;

    internal ImageGraphResult? Take(CompiledImageGraph graph, ImageGraphFrameContext frame)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (_result is not { } result) return null;
        bool matches = ReferenceEquals(_graph, graph) && MatchesFrame(graph, result.Context, frame);
        _reclaim?.Dispose(); _reclaim = null;
        _graph = null; _result = null;
        if (matches) return result;
        result.Dispose(); return null;
    }

    // true 才转移所有权；拒绝和异常由调用方释放原结果。
    internal bool TryStore(CompiledImageGraph graph, ImageGraphResult result)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (!graph.Plan.Definition.Inputs.IsEmpty || graph.Plan.Definition.CompositeCoverage is not null
            || result.Coverage is not null || !result.Diagnostics.IsEmpty || !Fits(result.Output))
            return false;
        Clear();
        _graph = graph; _result = result;
        try { _reclaim = resources.RegisterReclaimable(result.Output.Image.Handle, Clear); }
        catch { _graph = null; _result = null; throw; }
        return true;
    }

    // 图实例固定包修订、编译计划、设备和色彩编码；无声明输入排除目标／背景／资源依赖。
    // 浮点按位比较，避免把 shader 可观察的 +0/-0 当成同一输入。不使用有碰撞的摘要键。
    internal static bool MatchesFrame(CompiledImageGraph graph, ImageGraphFrameContext a, ImageGraphFrameContext b)
        => ReferenceEquals(a.ShaderInputs, b.ShaderInputs) && a.TimeUs == b.TimeUs && Same(a.CanvasWidth, b.CanvasWidth) && Same(a.CanvasHeight, b.CanvasHeight)
            && Same(a.TargetBounds.Left, b.TargetBounds.Left) && Same(a.TargetBounds.Top, b.TargetBounds.Top)
            && Same(a.TargetBounds.Right, b.TargetBounds.Right) && Same(a.TargetBounds.Bottom, b.TargetBounds.Bottom)
            && Same(a.DensityX, b.DensityX) && Same(a.DensityY, b.DensityY) && a.Transparent == b.Transparent
            && SameParameters(graph, a.Parameters, b.Parameters) && SameUniforms(a.Uniforms, b.Uniforms) && a.Transforms.Equals(b.Transforms);

    private static bool SameParameters(CompiledImageGraph graph, ParameterValues a, ParameterValues b)
    {
        if (ReferenceEquals(a, b)) return true;
        if (!a.Ids.SequenceEqual(b.Ids)) return false;
        foreach (string id in a.Ids)
        {
            if (!graph.Plan.Parameters.TryGetValue(id, out var parameter)) return false;
            bool same = parameter switch
            {
                EffectParameterConstraint.Number => Same(a.GetNumber(id), b.GetNumber(id)),
                EffectParameterConstraint.Whole => a.GetInteger(id) == b.GetInteger(id),
                EffectParameterConstraint.Toggle => a.GetBoolean(id) == b.GetBoolean(id),
                EffectParameterConstraint.Color => SameColor(a.GetColor(id), b.GetColor(id)),
                EffectParameterConstraint.Choice => StringComparer.Ordinal.Equals(a.GetEnum(id), b.GetEnum(id)),
                EffectParameterConstraint.Duration => a.GetDuration(id) == b.GetDuration(id),
                EffectParameterConstraint.Text => StringComparer.Ordinal.Equals(a.GetText(id), b.GetText(id)),
                EffectParameterConstraint.Curve => SameCurve(a.GetCurve(id), b.GetCurve(id)),
                EffectParameterConstraint.Asset => a.GetAsset(id) == b.GetAsset(id),
                _ => false,
            };
            if (!same) return false;
        }
        return true;
    }

    private static bool SameCurve(CurveValue a, CurveValue b) => (a, b) switch
    {
        (CurveValue.Easing x, CurveValue.Easing y) => x.Kind == y.Kind,
        (CurveValue.CubicBezier x, CurveValue.CubicBezier y) => SamePoint(x.First, y.First) && SamePoint(x.Second, y.Second),
        (CurveValue.ControlPoints x, CurveValue.ControlPoints y) => x.Points.Length == y.Points.Length
            && x.Points.Zip(y.Points).All(pair => SamePoint(pair.First, pair.Second)),
        _ => false,
    };
    private static bool SamePoint(Point2 a, Point2 b) => Same(a.X, b.X) && Same(a.Y, b.Y);
    private static bool SameColor(ColorRgba a, ColorRgba b)
        => Same(a.Red, b.Red) && Same(a.Green, b.Green) && Same(a.Blue, b.Blue) && Same(a.Alpha, b.Alpha);
    private static bool Same(double a, double b) => BitConverter.DoubleToInt64Bits(a) == BitConverter.DoubleToInt64Bits(b);
    private static bool SameUniforms(GraphUniformValues a, GraphUniformValues b)
    {
        if (ReferenceEquals(a, b)) return true;
        return a.Values.Count == b.Values.Count && a.Values.All(pair => b.Values.TryGetValue(pair.Key, out var value)
            && pair.Value.Kind == value.Kind && pair.Value.ArrayLength == value.ArrayLength && pair.Value.Image == value.Image
            && pair.Value.Numbers.Length == value.Numbers.Length && pair.Value.Numbers.Zip(value.Numbers).All(item => Same(item.First, item.Second))
            && pair.Value.Integers.SequenceEqual(value.Integers));
    }

    internal void Clear()
    {
        _reclaim?.Dispose(); _reclaim = null;
        var result = _result; _graph = null; _result = null;
        var blur = _blur; _blur = null; _blurKey = default;
        result?.Dispose(); blur?.Dispose();
    }
    public void Dispose() { if (_disposed) return; _disposed = true; Clear(); }
}
