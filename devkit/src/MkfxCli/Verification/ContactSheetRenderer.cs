using System.Globalization;
using MakoKaraGenerator.MkfxCli.Runtime;
using SkiaSharp;

namespace MakoKaraGenerator.MkfxCli.Verification;

internal sealed record ContactSheetFrame(RenderedFrameData Frame, long ChangedPixels);

internal static class ContactSheetRenderer
{
    /// <summary>
    /// 将一个变体的 normal（上行）与 transparent（下行，叠加深色棋盘格底纹）采样帧拼为单张验收拼图，
    /// 便于人类一眼检查与 Agent 单次读图自检全生命周期。
    /// </summary>
    internal static void WriteContactSheet(
        string outputPath,
        string title,
        string subtitle,
        IReadOnlyList<ContactSheetFrame> normalFrames,
        IReadOnlyList<ContactSheetFrame> transparentFrames)
    {
        int count = Math.Max(1, Math.Max(normalFrames.Count, transparentFrames.Count));
        int cols = count <= 4 ? count : 3;
        int bands = (count + cols - 1) / cols;
        int srcW = normalFrames.Count > 0 ? normalFrames[0].Frame.Width : (transparentFrames.Count > 0 ? transparentFrames[0].Frame.Width : 1280);
        int srcH = normalFrames.Count > 0 ? normalFrames[0].Frame.Height : (transparentFrames.Count > 0 ? transparentFrames[0].Frame.Height : 720);

        int cellW = Math.Min(1680 / cols, 720);
        int cellH = (int)Math.Round(cellW * (srcH / (double)srcW));
        const int pad = 12;
        const int headerH = 56;
        const int labelH = 26;

        int rows = bands * ((normalFrames.Count > 0 ? 1 : 0) + (transparentFrames.Count > 0 ? 1 : 0));
        int totalW = pad + cols * (cellW + pad);
        int totalH = headerH + pad + rows * (cellH + labelH + pad);

        using var surface = SKSurface.Create(new SKImageInfo(totalW, totalH, SKColorType.Bgra8888, SKAlphaType.Premul));
        var canvas = surface.Canvas;
        canvas.Clear(new SKColor(18, 21, 28));

        using var typeface = LoadLabelTypeface();
        using var titleFont = new SKFont(typeface, 20f);
        using var subFont = new SKFont(typeface, 13f);
        using var badgeFont = new SKFont(typeface, 13f);
        using var textPaint = new SKPaint { Color = new SKColor(238, 242, 248), IsAntialias = true };
        using var subPaint = new SKPaint { Color = new SKColor(156, 168, 188), IsAntialias = true };
        using var borderPaint = new SKPaint { Color = new SKColor(60, 68, 84), Style = SKPaintStyle.Stroke, StrokeWidth = 1f };

        canvas.DrawText(title, pad, 26, SKTextAlign.Left, titleFont, textPaint);
        canvas.DrawText(subtitle, pad, 46, SKTextAlign.Left, subFont, subPaint);

        int rowIndex = 0;
        for (int offset = 0; offset < count; offset += cols)
        {
            // 每一组的两行使用相同的时间列，便于直接比较媒体底和透明底。
            if (normalFrames.Count > 0)
                DrawRow(canvas, normalFrames.Skip(offset).Take(cols).ToArray(), "NORMAL", false, rowIndex++,
                    cellW, cellH, pad, headerH, labelH, badgeFont, textPaint, borderPaint);
            if (transparentFrames.Count > 0)
                DrawRow(canvas, transparentFrames.Skip(offset).Take(cols).ToArray(), "TRANSPARENT", true, rowIndex++,
                    cellW, cellH, pad, headerH, labelH, badgeFont, textPaint, borderPaint);
        }

        Directory.CreateDirectory(Path.GetDirectoryName(outputPath)!);
        using var image = surface.Snapshot();
        using var data = image.Encode(SKEncodedImageFormat.Png, 100);
        File.WriteAllBytes(outputPath, data.ToArray());
    }

    /// <summary>
    /// 基于透明采样帧的非零 Alpha 联合包围盒自动裁切并放大，叠加纯深色舞台背景输出多列网格特写拼图，
    /// 便于无需手写外部脚本即可直接检查浅色辉光、细波纹、微粒与 Ruby 细节。
    /// </summary>
    internal static void WriteFocusSheet(
        string outputPath,
        string title,
        string subtitle,
        IReadOnlyList<ContactSheetFrame> transparentFrames)
    {
        if (transparentFrames.Count == 0)
            return;

        int srcW = transparentFrames[0].Frame.Width;
        int srcH = transparentFrames[0].Frame.Height;
        SKRectI crop = ComputeContentCrop(transparentFrames, srcW, srcH, padPx: 48);

        int cols = Math.Min(3, transparentFrames.Count);
        int rows = (transparentFrames.Count + cols - 1) / cols;
        int cellW = cols == 1 ? Math.Clamp(crop.Width, 640, 960) : Math.Clamp(crop.Width, 480, 620);
        int cellH = Math.Clamp((int)Math.Round(cellW * (crop.Height / (double)crop.Width)), 140, 520);

        const int pad = 12;
        const int headerH = 56;
        const int labelH = 26;

        int totalW = pad + cols * (cellW + pad);
        int totalH = headerH + pad + rows * (cellH + labelH + pad);

        using var surface = SKSurface.Create(new SKImageInfo(totalW, totalH, SKColorType.Bgra8888, SKAlphaType.Premul));
        var canvas = surface.Canvas;
        canvas.Clear(new SKColor(14, 17, 24));

        using var typeface = LoadLabelTypeface();
        using var titleFont = new SKFont(typeface, 20f);
        using var subFont = new SKFont(typeface, 13f);
        using var badgeFont = new SKFont(typeface, 13f);
        using var textPaint = new SKPaint { Color = new SKColor(238, 242, 248), IsAntialias = true };
        using var subPaint = new SKPaint { Color = new SKColor(156, 168, 188), IsAntialias = true };
        using var borderPaint = new SKPaint { Color = new SKColor(60, 68, 84), Style = SKPaintStyle.Stroke, StrokeWidth = 1f };
        using var labelBg = new SKPaint { Color = new SKColor(24, 29, 40) };
        using var errPaint = new SKPaint { Color = new SKColor(255, 110, 110), IsAntialias = true };

        canvas.DrawText($"{title}  [FOCUS]", pad, 26, SKTextAlign.Left, titleFont, textPaint);
        canvas.DrawText($"{subtitle}  crop={crop.Width}x{crop.Height}@({crop.Left},{crop.Top})", pad, 46, SKTextAlign.Left, subFont, subPaint);

        var srcRect = new SKRect(crop.Left, crop.Top, crop.Right, crop.Bottom);

        for (int idx = 0; idx < transparentFrames.Count; idx++)
        {
            int col = idx % cols;
            int row = idx / cols;
            int left = pad + col * (cellW + pad);
            int top = headerH + pad + row * (cellH + labelH + pad);
            var imgRect = new SKRect(left, top, left + cellW, top + cellH);

            using (var stagePaint = new SKPaint
            {
                Shader = SKShader.CreateLinearGradient(
                    new SKPoint(imgRect.Left, imgRect.Top),
                    new SKPoint(imgRect.Left, imgRect.Bottom),
                    [new SKColor(16, 21, 36), new SKColor(24, 33, 56), new SKColor(14, 18, 30)],
                    [0f, 0.55f, 1f],
                    SKShaderTileMode.Clamp),
            })
            {
                canvas.DrawRect(imgRect, stagePaint);
            }

            var item = transparentFrames[idx];
            using var bmp = FixtureFactory.ToBitmap(item.Frame.Width, item.Frame.Height, item.Frame.Pixels);
            using var img = SKImage.FromBitmap(bmp);
            float scale = Math.Min(imgRect.Width / srcRect.Width, imgRect.Height / srcRect.Height);
            float w = srcRect.Width * scale, h = srcRect.Height * scale;
            var destination = SKRect.Create(imgRect.MidX - w / 2, imgRect.MidY - h / 2, w, h);
            canvas.DrawImage(img, srcRect, destination, new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.Linear));
            canvas.DrawRect(imgRect, borderPaint);

            var capRect = new SKRect(left, top + cellH, left + cellW, top + cellH + labelH);
            canvas.DrawRect(capRect, labelBg);
            canvas.DrawRect(capRect, borderPaint);

            string caption = string.Create(CultureInfo.InvariantCulture,
                $"FOCUS  {item.Frame.TimeUs / 1e6:F2}s   Δ{item.ChangedPixels:N0}px{(item.Frame.HasError ? " [ERR]" : "")}");
            canvas.DrawText(caption, left + 8, top + cellH + 17, SKTextAlign.Left, badgeFont, item.Frame.HasError ? errPaint : textPaint);
        }

        Directory.CreateDirectory(Path.GetDirectoryName(outputPath)!);
        using var image = surface.Snapshot();
        using var data = image.Encode(SKEncodedImageFormat.Png, 100);
        File.WriteAllBytes(outputPath, data.ToArray());
    }

    private static SKRectI ComputeContentCrop(IReadOnlyList<ContactSheetFrame> frames, int width, int height, int padPx)
    {
        int minX = width;
        int minY = height;
        int maxX = -1;
        int maxY = -1;

        for (int f = 0; f < frames.Count; f++)
        {
            var frame = frames[f].Frame;
            if (frame.Width != width || frame.Height != height)
                continue;
            byte[] px = frame.Pixels;
            for (int y = 0; y < height; y++)
            {
                int rowBase = y * width * 4;
                for (int x = 0; x < width; x++)
                {
                    if (px[rowBase + x * 4 + 3] > 4)
                    {
                        if (x < minX) minX = x;
                        if (x > maxX) maxX = x;
                        if (y < minY) minY = y;
                        if (y > maxY) maxY = y;
                    }
                }
            }
        }

        if (maxX < minX || maxY < minY)
        {
            int cw = Math.Min(width, Math.Max(320, width * 6 / 10));
            int ch = Math.Min(height, Math.Max(180, height * 4 / 10));
            int cx = (width - cw) / 2;
            int cy = (height - ch) / 2;
            return new SKRectI(cx, cy, cx + cw, cy + ch);
        }

        int left = Math.Max(0, minX - padPx);
        int top = Math.Max(0, minY - padPx);
        int right = Math.Min(width, maxX + 1 + padPx);
        int bottom = Math.Min(height, maxY + 1 + padPx);

        const int minCropW = 320;
        const int minCropH = 180;
        if (right - left < minCropW)
        {
            int cx = (left + right) / 2;
            left = Math.Clamp(cx - minCropW / 2, 0, Math.Max(0, width - minCropW));
            right = Math.Min(width, left + minCropW);
        }
        if (bottom - top < minCropH)
        {
            int cy = (top + bottom) / 2;
            top = Math.Clamp(cy - minCropH / 2, 0, Math.Max(0, height - minCropH));
            bottom = Math.Min(height, top + minCropH);
        }

        return new SKRectI(left, top, right, bottom);
    }

    private static void DrawRow(
        SKCanvas canvas,
        IReadOnlyList<ContactSheetFrame> frames,
        string modeLabel,
        bool drawChecker,
        int rowIndex,
        int cellW,
        int cellH,
        int pad,
        int headerH,
        int labelH,
        SKFont badgeFont,
        SKPaint textPaint,
        SKPaint borderPaint)
    {
        int top = headerH + pad + rowIndex * (cellH + labelH + pad);
        using var labelBg = new SKPaint { Color = new SKColor(28, 33, 44) };
        using var errPaint = new SKPaint { Color = new SKColor(255, 110, 110), IsAntialias = true };

        for (int col = 0; col < frames.Count; col++)
        {
            int left = pad + col * (cellW + pad);
            var item = frames[col];
            var imgRect = new SKRect(left, top, left + cellW, top + cellH);

            if (drawChecker)
                DrawAlphaCheckerboard(canvas, imgRect, tileSize: 12);

            using var bmp = FixtureFactory.ToBitmap(item.Frame.Width, item.Frame.Height, item.Frame.Pixels);
            using var img = SKImage.FromBitmap(bmp);
            canvas.DrawImage(img, imgRect, new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.Linear));
            canvas.DrawRect(imgRect, borderPaint);

            var capRect = new SKRect(left, top + cellH, left + cellW, top + cellH + labelH);
            canvas.DrawRect(capRect, labelBg);
            canvas.DrawRect(capRect, borderPaint);

            string caption = string.Create(CultureInfo.InvariantCulture,
                $"{modeLabel}  {item.Frame.TimeUs / 1e6:F2}s   Δ{item.ChangedPixels:N0}px{(item.Frame.HasError ? " [ERR]" : "")}");
            canvas.DrawText(caption, left + 8, top + cellH + 17, SKTextAlign.Left, badgeFont, item.Frame.HasError ? errPaint : textPaint);
        }
    }

    private static void DrawAlphaCheckerboard(SKCanvas canvas, SKRect rect, int tileSize)
    {
        using var light = new SKPaint { Color = new SKColor(46, 51, 62) };
        using var dark = new SKPaint { Color = new SKColor(30, 34, 42) };
        canvas.Save();
        canvas.ClipRect(rect);
        for (float y = rect.Top; y < rect.Bottom; y += tileSize)
        {
            int iy = (int)((y - rect.Top) / tileSize);
            for (float x = rect.Left; x < rect.Right; x += tileSize)
            {
                int ix = (int)((x - rect.Left) / tileSize);
                canvas.DrawRect(x, y, tileSize, tileSize, ((ix + iy) & 1) == 0 ? light : dark);
            }
        }
        canvas.Restore();
    }

    internal static SKTypeface LoadLabelTypeface() => DevKitFont.OpenFace(DevKitFont.Chinese);
}
