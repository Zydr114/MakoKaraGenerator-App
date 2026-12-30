using MakoKaraGenerator.Core.Effects;
using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed partial class SkiaOverlayRenderer
{
    private SkiaGraphSurface SpriteImage(Fx.Sprite sprite) => imageEffects?.GetSpriteImage(sprite.Image)
        ?? throw new PreparedFrameException("SpriteResourcesRequired", "精灵需要帧外固定图片集合，不能在帧内读文件或忽略输出。");
    private static SKMatrix SpriteMatrix(Fx.Sprite sprite) => new((float)sprite.UnitToWorld.A, (float)sprite.UnitToWorld.C, (float)sprite.UnitToWorld.Tx,
        (float)sprite.UnitToWorld.B, (float)sprite.UnitToWorld.D, (float)sprite.UnitToWorld.Ty, 0, 0, 1);
    private static void ValidateNativeSprite(Fx.Sprite sprite)
    {
        var matrix = sprite.UnitToWorld;
        var values = new[] { matrix.A, matrix.B, matrix.C, matrix.D, matrix.Tx, matrix.Ty };
        if (values.Any(value => !float.IsFinite((float)value) || value != 0 && (float)value == 0)
            || !SpriteMatrix(sprite).TryInvert(out var inverse)
            || new[] { inverse.ScaleX, inverse.ScaleY, inverse.SkewX, inverse.SkewY, inverse.TransX, inverse.TransY }.Any(value => !float.IsFinite(value)))
            throw new PreparedFrameException("UnsupportedNativeOverlay", "精灵矩阵超出后端精度或不可逆。");
        foreach (var point in new Fx.Point2[] { new(0, 0), new(1, 0), new(0, 1), new(1, 1) }) NativePoint(matrix.Map(point), 0, positive: false);
        var source = sprite.Source;
        if ((float)source.Right <= (float)source.Left || (float)source.Bottom <= (float)source.Top)
            throw new PreparedFrameException("UnsupportedNativeOverlay", "精灵裁片低于后端精度，不能静默绘制空图。");
    }
    internal static T OverlayOperation<T>(PreparedRenderFrame frame, Fx.OverlayBatch batch, string operation, Func<T> action)
    {
        try { return action(); }
        catch (OperationCanceledException) { throw; }
        catch (EffectFailureException) { throw; }
        catch (Exception error)
        {
            var owner = frame.OverlayOwners.SingleOrDefault(owner => owner.InstanceId == batch.InstanceId);
            if (owner is null) throw;
            string code = error switch { PreparedFrameException prepared => prepared.Code, ImageSurfaceBudgetException budget => budget.Code,
                Fx.EffectOutputException output => output.Code, ShaderProgramException shader => shader.Code, EffectPackageException package => package.Code, _ => operation + "RenderFailed" };
            throw owner.Failure(frame.TimeUs, code, error);
        }
    }
    internal IDisposable BorrowSpriteImages(RenderRequest request, ImageSurfaceBudgetFrame resources)
    {
        List<IDisposable> leases = [];
        try
        {
            if (request.PreparedFrame is { GlyphFaces.IsEmpty: false } glyphs)
            {
                var handles = glyphs.GlyphFaces.Values.SelectMany(face => face.Images()).Distinct();
                leases.Add(resources.BorrowInputs(handles.Select(MeshTexture)));
            }
            if (request.PreparedFrame is { } frame)
                foreach (var batch in Sources(frame).OfType<Fx.SpriteBatch>())
                {
                    request.CancellationToken.ThrowIfCancellationRequested();
                    leases.Add(OverlayOperation(frame, batch, "Sprite", () => resources.BorrowInputs(batch.Sprites.Select(SpriteImage))));
                }
            if (request.PreparedFrame is { } prepared)
                foreach (var batch in Sources(prepared).OfType<Fx.V2.DynamicVisualBatch>())
                {
                    request.CancellationToken.ThrowIfCancellationRequested();
                    if (batch.Texture is { } texture)
                        leases.Add(OverlayOperation(prepared, batch, "MeshTexture", () => resources.BorrowInputs([MeshTexture(texture)])));
                }
            return new OverlayImageLeases(leases);
        }
        catch { foreach (var lease in leases) lease.Dispose(); throw; }
    }
    private static bool IsIdentityTint(Fx.ColorRgba tint)
        => tint.Red == 1d && tint.Green == 1d && tint.Blue == 1d && tint.Alpha == 1d;

    private static bool IsUnitSource(Fx.Rect2 source)
        => source.Left == 0d && source.Top == 0d && source.Right == 1d && source.Bottom == 1d;

    private void DrawSprites(SKCanvas canvas, Fx.SpriteBatch batch, RenderRequest request)
    {
        var sprites = batch.Sprites;
        if (sprites.IsEmpty) return;
        using SKPaint paint = new() { IsAntialias = request.Quality != RenderQuality.Draft, Color = SKColors.White };
        Dictionary<Fx.ImageHandle, (SKImage Image, SKImage? Raster)> resolvedImages = [];
        Dictionary<(Fx.ImageHandle Image, Fx.Rect2 Source), SKShader> cachedShaders = [];
        SKColorFilter? lastTintFilter = null;
        Fx.ColorRgba lastTint = default;
        bool hasLastTint = false;
        try
        {
            for (int i = 0; i < sprites.Length; i++)
            {
                if ((i & 63) == 0) request.CancellationToken.ThrowIfCancellationRequested();
                var sprite = sprites[i];
                if (!resolvedImages.TryGetValue(sprite.Image, out var imgEntry))
                {
                    var img = SpriteImage(sprite).ImageForDevice(device, out var raster);
                    imgEntry = (img, raster);
                    resolvedImages[sprite.Image] = imgEntry;
                }

                var shaderKey = (sprite.Image, sprite.Source);
                if (!cachedShaders.TryGetValue(shaderKey, out var shader))
                {
                    shader = IsUnitSource(sprite.Source)
                        ? imgEntry.Image.ToShader(SKShaderTileMode.Clamp, SKShaderTileMode.Clamp,
                            new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.None),
                            SKMatrix.CreateScale(1f / imgEntry.Image.Width, 1f / imgEntry.Image.Height))
                        : SceneSpriteProgram.CreateShader(imgEntry.Image, sprite.Source, request.CancellationToken);
                    cachedShaders[shaderKey] = shader;
                }

                var tint = sprite.Tint;
                if (IsIdentityTint(tint))
                {
                    paint.ColorFilter = null;
                }
                else
                {
                    if (!hasLastTint || tint != lastTint)
                    {
                        lastTintFilter?.Dispose();
                        lastTintFilter = SKColorFilter.CreateColorMatrix([
                            (float)tint.Red, 0, 0, 0, 0, 0, (float)tint.Green, 0, 0, 0,
                            0, 0, (float)tint.Blue, 0, 0, 0, 0, 0, (float)tint.Alpha, 0]);
                        lastTint = tint;
                        hasLastTint = true;
                    }
                    paint.ColorFilter = lastTintFilter;
                }

                paint.Shader = shader;
                canvas.Save();
                try
                {
                    canvas.Concat(SpriteMatrix(sprite));
                    canvas.DrawRect(new SKRect(0, 0, 1, 1), paint);
                }
                finally { canvas.Restore(); }
            }
        }
        finally
        {
            paint.ColorFilter = null;
            paint.Shader = null;
            lastTintFilter?.Dispose();
            foreach (var shader in cachedShaders.Values) shader.Dispose();
            foreach (var entry in resolvedImages.Values) entry.Raster?.Dispose();
        }
    }
    private sealed class OverlayImageLeases(List<IDisposable> leases) : IDisposable
    {
        public void Dispose() { foreach (var lease in leases) lease.Dispose(); }
    }
}
