using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class CompiledImageGraph
{
    // 由所属固定包借用，包释放时先销毁图，后释放图片。独立图无隐式图片目录。
    internal PackageGraphImages? PackageImages { private get; set; }

    // 覆盖的是特定节点的特定 child，不会替换复用同一固定输入的其他节点。
    // 原输入仍按图计划验收，动态图片按真实原始像素尺寸纳入活动预算。
    private TextureInputs? ResolveTextures(ImageGraphFrameContext frame, CancellationToken token)
    {
        TextureInputs? result = null;
        try
        {
            foreach (var (key, value) in frame.Uniforms.Values)
            {
                if (value.Image is not { } handle) continue;
                token.ThrowIfCancellationRequested();
                var id = handle.Identity;
                if (PackageImages is not { } package || id.PackageId != package.PackageId || id.Revision != package.Revision)
                    throw Error("InvalidImageResource", "nodes." + key.NodeId, "纹理图片须属于当前图的固定包修订。");
                var image = package.BorrowImage(id.ExportId);
                if (!_activeNodes.Any(node => node.Id == key.NodeId)) continue;
                result ??= new();
                var descriptor = new GraphSurfaceDescriptor(new(0, 0, image.Width, image.Height),
                    GraphCoordinateSpace.Canvas, SceneMatrix.Identity, 1, 1);
                var surface = SkiaGraphSurface.Borrow(image, descriptor, ShaderSurfaceKind.Color, _device);
                result.Add(key, surface);
                ValidateSurface(surface, ShaderSurfaceKind.Color, "nodes." + key.NodeId + ".children." + key.Name, token);
            }
            return result;
        }
        catch { result?.Dispose(); throw; }
    }

    private sealed class TextureInputs : Dictionary<(string Node, string Child), SkiaGraphSurface>, IDisposable
    {
        public void Dispose()
        {
            foreach (var surface in Values) surface.Dispose();
            Clear();
        }
    }
}
