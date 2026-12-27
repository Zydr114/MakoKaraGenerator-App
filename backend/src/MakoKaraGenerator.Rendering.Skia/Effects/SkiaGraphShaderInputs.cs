using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

// 非线性变形只在具体节点读取源坐标时才申请映射表，表的预留与 shader 一起释放。
internal sealed record SkiaGraphShaderInputs : GraphShaderInputs
{
    internal Core.Media.AudioSpectrumTrack? AudioSpectrum { get; init; }
    internal Func<ImageSurfaceBudgetFrame, CancellationToken, (SKShader Shader, IDisposable? Reservation)>? CreateLocalMap { get; init; }
    internal Func<ImageSurfaceBudgetFrame, CancellationToken, (SKShader Shader, IDisposable? Reservation)>? CreateGlyphMap { get; init; }
}

internal static class ShaderHostBindings
{
    internal static UniformValues Bind(UniformValues values, ShaderProgramDefinition program, ImageGraphFrameContext frame)
    {
        if (program.Expansion is not { Uniforms.IsEmpty: false } expansion) return values;
        var inputs = frame.ShaderInputs;
        var target = inputs?.TargetBounds ?? frame.TargetBounds;
        var matrix = inputs?.CanvasToLocal ?? MakoKaraGenerator.Core.Projects.SceneMatrix.Identity;
        var segments = inputs?.SweepSegments ?? [];
        if (segments.IsDefault || segments.Length > MakoShaderPreprocessor.MaximumSweepSegments && expansion.Fields.Contains("sweepAge"))
            throw new ShaderProgramException("ShaderSweepBudgetExceeded", program.SourcePath, "sweepAge", "分段扫字年龄最多支持 16 段。");

        UniformValue Value(string name) => name switch
        {
            "mkgTime" => UniformValue.Float(frame.TimeUs / 1_000_000d),
            "mkgRasterDensity" => UniformValue.Float2(frame.DensityX, frame.DensityY),
            "mkgCanvasSize" => UniformValue.Float2(frame.CanvasWidth, frame.CanvasHeight),
            "mkgInverse" => UniformValue.Matrix3x3(matrix.A, matrix.C, matrix.Tx, matrix.B, matrix.D, matrix.Ty, 0, 0, 1),
            "mkgWarp" => UniformValue.Float(inputs is SkiaGraphShaderInputs { CreateLocalMap: not null } ? 1 : 0),
            "mkgTargetRect" => Box(target),
            "mkgCaptureRect" => Box(frame.TargetBounds),
            "mkgGlyphRect" => Box(inputs?.GlyphBounds ?? target),
            "mkgTokenRect" => Box(inputs?.TokenBounds ?? target),
            "mkgLineRect" => Box(inputs?.LineBounds ?? target),
            "mkgTargetSize" => UniformValue.Float2(target.Width, target.Height),
            "mkgInkBounds" => Bounds(inputs?.InkBounds ?? target),
            "mkgFontSize" => UniformValue.Float(inputs?.FontSize ?? 0),
            "mkgVisualIndex" => UniformValue.Float(inputs?.VisualIndex ?? 0),
            "mkgClusterCount" => UniformValue.Float(inputs?.ClusterCount ?? 0),
            "mkgSeed" => UniformValue.Float(inputs?.Seed ?? 0),
            "mkgRevealProgress" => UniformValue.Float(inputs?.RevealProgress ?? 0),
            "mkgExitProgress" => UniformValue.Float(inputs?.ExitProgress ?? 0),
            "mkgSingingProgress" => UniformValue.Float(inputs?.SingingProgress ?? 0),
            "mkgSweepPositionX" => UniformValue.Float(inputs?.SweepPositionX ?? 0),
            "mkgSweepProgress" => UniformValue.Float(inputs?.SweepProgress ?? 0),
            "mkgSweepSpeed" => UniformValue.Float(inputs?.SweepSpeed ?? 0),
            "mkgSweepDirection" => UniformValue.Float(inputs?.SweepDirection ?? 0),
            "mkgSweepStarted" => UniformValue.Float(inputs?.SweepStarted == true ? 1 : 0),
            "mkgSweepCount" => UniformValue.Int(segments.Length),
            "mkgSweepSegments" => UniformValue.Array(Enumerable.Range(0, MakoShaderPreprocessor.MaximumSweepSegments).Select(index =>
            {
                if (index >= segments.Length) return UniformValue.Float4(0, 0, 0, 0);
                var s = segments[index];
                return UniformValue.Float4(s.StartX, s.EndX, (frame.TimeUs-s.StartUs) / 1_000_000d, (frame.TimeUs-s.EndUs) / 1_000_000d);
            })),
            _ => throw new ShaderProgramException("ShaderInputUnknown", program.SourcePath, name, "无法解析自动输入。"),
        };
        return new(values.Values.Concat(expansion.Uniforms.Select(u => KeyValuePair.Create(u.Name, Value(u.Name)))));

        UniformValue Box(GraphRect rect) => rect.IsValid
            ? UniformValue.Float4(rect.Left, rect.Top, rect.Width, rect.Height)
            : throw new ShaderProgramException("ShaderLocalBoundsInvalid", program.SourcePath, "bounds", "局部坐标框必须有限且非空。");
        static UniformValue Bounds(GraphRect rect) => UniformValue.Float4(rect.Left, rect.Top, rect.Right, rect.Bottom);
    }
}
