using MakoKaraGenerator.Core.Effects;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class CompiledImageGraph
{
    private static ImageGraphFrameContext NodeFrame(ImageGraphNode node, ImageGraphFrameContext frame)
    {
        if (node is not ImageGraphNode.RuntimeShader { ResolutionScale: not 1 } shader) return frame;
        return frame with { DensityX = frame.DensityX * shader.ResolutionScale, DensityY = frame.DensityY * shader.ResolutionScale };
    }

    // Skia 无单通道有符号 R16F；AlphaF16 会钳制到 [0,1]。CPU 用 RG16F 填充空通道，
    // Ganesh Vulkan 采用可渲染的 RGBA16F。预检和实际申请按真实存储字节计费。
    private SKImageInfo SurfaceInfo(int width, int height, ShaderSurfaceKind kind, ShaderSurfaceFormat format)
    {
        if (kind == ShaderSurfaceKind.Color) return SkiaColorSpaces.LinearColor(width, height);
        if (kind == ShaderSurfaceKind.Coverage)
            return new(width, height, format == ShaderSurfaceFormat.R8 ? SKColorType.Alpha8 : SKColorType.Bgra8888, SKAlphaType.Premul);
        if (kind != ShaderSurfaceKind.Normal && format != ShaderSurfaceFormat.RGBA16F && _device.Info.Backend == "cpu")
            return new(width, height, SKColorType.RgF16, SKAlphaType.Opaque);
        // 无色彩空间，Src 直写，ToRawShader 原通道读取。Skia Premul 表示不要再次预乘。
        return new(width, height, SKColorType.RgbaF16, SKAlphaType.Premul);
    }
}
