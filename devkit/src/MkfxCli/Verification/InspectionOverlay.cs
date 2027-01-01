using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.Rendering;
using SkiaSharp;

namespace MakoKaraGenerator.MkfxCli.Verification;

// 直接消费工坊的 RenderFrameInspection。几何、播放头与粒子来自被显示的那一帧。
internal sealed class InspectionOverlay : IDisposable
{
    private static readonly string[] Layers = ["clusters", "ruby", "cursors", "particles", "effects"];
    private readonly SKTypeface _face = ContactSheetRenderer.LoadLabelTypeface();
    internal string[] Selected { get; }
    private InspectionOverlay(string[] selected) => Selected = selected;
    public void Dispose() => _face.Dispose();

    internal static InspectionOverlay? Parse(ParsedArgs args)
    {
        var values = args.GetOptions("debug-layers");
        if (values.Count == 0) return args.HasFlag("debug-overlay") ? new(Layers) : null;
        var selected = values.SelectMany(v => v.ToLowerInvariant().Split(',', StringSplitOptions.TrimEntries)).Distinct().ToArray();
        if (selected.Any(name => !Layers.Contains(name)))
            throw new CliUsageException("--debug-layers 可选 " + string.Join(", ", Layers));
        return new(selected);
    }

    internal void Draw(byte[] pixels, int width, int height, RenderFrameInspection? inspection)
    {
        if (inspection is null) throw new InvalidOperationException("本帧缺少调试投影。");
        using var bitmap = FixtureFactory.ToBitmap(width, height, pixels);
        using var canvas = new SKCanvas(bitmap);
        canvas.Scale((float)width / inspection.Canvas.Width, (float)height / inspection.Canvas.Height);
        float size = Math.Clamp(inspection.Canvas.Height / 45f, 10, 36);
        float stroke = Math.Max(1, size * .085f);
        using var paint = new SKPaint { IsAntialias = true, StrokeWidth = stroke, Style = SKPaintStyle.Stroke };
        using var font = new SKFont(_face, size);
        using var text = new SKPaint { IsAntialias = true };
        using var halo = new SKPaint { IsAntialias = true, Style = SKPaintStyle.Stroke, StrokeWidth = size * .24f,
            Color = new(7, 12, 21, 235), StrokeJoin = SKStrokeJoin.Round };
        using var dash = SKPathEffect.CreateDash([4 * stroke, 3 * stroke], 0);
        SKColor blue = new(77, 195, 255), broken = new(255, 82, 74), ruby = new(255, 128, 222),
            cursor = new(255, 208, 68), effect = new(162, 140, 255), particle = new(80, 250, 172, 220);

        void Label(float x, float y, string label, SKColor color)
        {
            text.Color = color;
            x = Math.Clamp(x, 1, Math.Max(1, inspection.Canvas.Width - font.MeasureText(label) - 2));
            y = Math.Clamp(y, size, Math.Max(size, inspection.Canvas.Height - 2));
            canvas.DrawText(label, x, y, SKTextAlign.Left, font, halo);
            canvas.DrawText(label, x, y, SKTextAlign.Left, font, text);
        }

        SKPoint? Polygon(double[]? coords, SKColor color, bool dashed = false, string? diagnostic = null, int row = 0, float? top = null)
        {
            if (coords is not { Length: >= 6 } || coords.Length % 2 != 0) return null;
            using var path = new SKPath();
            SKPoint sum = new();
            for (int i = 0; i < coords.Length; i += 2)
            {
                var p = new SKPoint((float)coords[i], (float)coords[i + 1]);
                if (i == 0) path.MoveTo(p); else path.LineTo(p);
                sum = new(sum.X + p.X, sum.Y + p.Y);
            }
            path.Close();
            paint.Color = color;
            paint.PathEffect = dashed ? dash : null;
            canvas.DrawPath(path, paint);
            if (!string.IsNullOrEmpty(diagnostic))
                Label(path.Bounds.Left, Math.Min(path.Bounds.Top, top ?? path.Bounds.Top) - size * (.55f + row * 1.2f), diagnostic, color);
            return new(sum.X * 2 / coords.Length, sum.Y * 2 / coords.Length);
        }

        void Dot(float x, float y, SKColor color)
        {
            text.Color = color;
            canvas.DrawCircle(x, y, size * .3f, text);
        }

        // 把标签移到整行（含变换后的字与注音）之外，不遮挡可见字形。
        var bounds = new Dictionary<string, (float Top, float Bottom)>();
        foreach (var token in inspection.Tokens)
        {
            var range = bounds.GetValueOrDefault(token.BindingId, (float.PositiveInfinity, float.NegativeInfinity));
            foreach (var polygon in token.Ruby.Select(r => r.Ink).Prepend(token.Ink))
            {
                if (polygon == null) continue;
                for (int i = 1; i < polygon.Length; i += 2)
                    range = (Math.Min(range.Item1, (float)polygon[i]), Math.Max(range.Item2, (float)polygon[i]));
            }
            bounds[token.BindingId] = range;
        }
        foreach (var token in inspection.Tokens)
        {
            if (Selected.Contains("clusters"))
            {
                Polygon(token.Ink, token.Independent ? new SKColor(255, 255, 255, 110) : broken,
                    !token.Independent, token.Independent ? null : token.DiagnosticCode);
                foreach (var cluster in token.Clusters)
                {
                    bool shared = cluster.OwnerTokenIds.Length > 1;
                    bool warn = shared || !cluster.Independent;
                    Polygon(cluster.Ink, warn ? broken : blue, warn,
                        warn ? cluster.DiagnosticCode ?? (shared ? $"shared x{cluster.OwnerTokenIds.Length}" : null) : null);
                }
            }
            if (Selected.Contains("ruby"))
            {
                foreach (var annotation in token.Ruby)
                {
                    if (Polygon(annotation.Ink, ruby) is not { } center || token.Ink is not { Length: >= 6 } ink) continue;
                    var owner = new SKPoint((float)ink.Where((_, i) => i % 2 == 0).Average(),
                        (float)ink.Where((_, i) => i % 2 != 0).Average());
                    paint.PathEffect = dash;
                    canvas.DrawLine(center, owner, paint);
                }
            }
        }
        if (Selected.Contains("effects"))
        {
            Dictionary<string, int> stacked = [];
            foreach (var instance in inspection.Effects)
            foreach (string id in instance.LineIds)
            {
                int row = stacked.GetValueOrDefault(id);
                stacked[id] = row + 1;
                string name = instance.PackageId is null ? instance.InstanceId : $"{instance.PackageId} · {instance.ExportId}";
                foreach (var line in inspection.Lines.Where(l => l.LineId == id))
                    Polygon(line.Bounds, effect, true, name, row, bounds.TryGetValue(line.BindingId, out var range) ? range.Top : null);
            }
        }
        if (Selected.Contains("particles"))
            foreach (var group in inspection.Particles)
                for (int i = 0; i + 1 < group.BirthPoints.Length; i += 2)
                    Dot((float)group.BirthPoints[i], (float)group.BirthPoints[i + 1], particle);
        if (Selected.Contains("cursors"))
            foreach (var c in inspection.Cursors)
            {
                paint.Color = cursor;
                paint.PathEffect = dash;
                canvas.DrawLine((float)c.Start[0], (float)c.Start[1], (float)c.End[0], (float)c.End[1], paint);
                float x = (float)c.Point[0], y = (float)c.Point[1];
                Dot(x, y, cursor);
                string source = c.ProgressSource switch
                {
                    "fromToken" => "字", "fromLine" => "行", "fromRubySegment" => "注音", _ => "—",
                };
                float below = bounds.TryGetValue(c.BindingId, out var range) ? Math.Max(y, range.Bottom) : y;
                Label(x + size / 2, below + size * 1.8f, $"{c.Progress * 100:F0}% {source}", cursor);
            }
        canvas.Flush();
        bitmap.GetPixelSpan().CopyTo(pixels);
    }
}
