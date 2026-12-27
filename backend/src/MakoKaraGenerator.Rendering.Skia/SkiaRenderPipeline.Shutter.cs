using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    // 所有输出端共用线性主表面，预览提交、sRGB 编码和 NV12 打包只在整个曝光结束后发生。
    private DrawDiagnostics DrawExposureToSurface(SKSurface output, RenderRequest request, Composition composition,
        RenderTarget target, SceneFrame? measuredScene, Func<long, SceneFrame>? measureSample = null)
    {
        using var resources = _surfaceBudget.BeginFrame();
        var svgWork = _overlays.BeginSvgWork();
        if (request.Exposure is not { } exposure)
            return DrawSceneToSurface(output, request, composition, target, measuredScene, resources, svgWork, null);

        // 只有一个额外的线性 RGBA16F 工作面。每个真实子时刻先画完整场景，再把预乘颜色与 alpha
        // 同权累加。空场景保持零贡献，绝不按对象的有效样本数重算权重。
        var info = SkiaColorSpaces.LinearColor(target.PixelWidth, target.PixelHeight);
        using var reserved = resources.Reserve(1, checked((long)info.RowBytes * info.Height), "ShutterSample");
        using var sample = _device.CreateSurface(info);
        using var add = new SKPaint { IsAntialias = false, BlendMode = SKBlendMode.Plus };
        var work = new GroupCompositionBudget();
        var material = ImmutableArray.CreateBuilder<RenderMaterialDiagnostic>();
        var images = ImmutableArray.CreateBuilder<RenderImageEffectDiagnostic>();
        var scenes = ImmutableArray.CreateBuilder<RuntimeDiagnosticSnapshot>(exposure.Samples.Length);
        output.Canvas.Clear(SKColors.Transparent);
        foreach (var row in exposure.Samples)
        {
            var child = request with { Exposure = null, PreparedFrame = row.Frame, TimeUs = row.Sample.TimeUs };
            ValidateRenderPreconditions(child, out _, out _);
            var scene = child.TimeUs == request.TimeUs ? measuredScene : measureSample?.Invoke(child.TimeUs);
            var diagnostics = DrawSceneToSurface(sample, child, composition, target, scene, resources, svgWork, work);
            material.AddRange(diagnostics.Materials);
            images.AddRange(diagnostics.Images);
            scenes.Add(diagnostics.Scene);
            request.CancellationToken.ThrowIfCancellationRequested();
            using var drawing = PerformanceTelemetry.Measure(PerformancePhase.Draw);
            work.Pass();
            using var image = sample.Snapshot() ?? throw new PreparedFrameException("ShutterSampleUnavailable", "无法固定线性快门样本。");
            add.ColorF = new(1, 1, 1, (float)row.Sample.Weight);
            output.Canvas.DrawImage(image, 0, 0, add);
        }
        request.CancellationToken.ThrowIfCancellationRequested();
        return new(material.DrainToImmutable(), images.DrainToImmutable(), RuntimeDiagnosticSnapshot.Combine(scenes.MoveToImmutable()));
    }
}
