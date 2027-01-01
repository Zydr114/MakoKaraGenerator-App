using System.Text.Json;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Application;

public static partial class EffectPackageScaffold
{
    private static Dictionary<string, string> BuildVisualTemplate(string packageId, string slug, string typeName, string displayName)
    {
        string cs = $$"""
            using System;
            using System.Collections.Immutable;
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;

            public sealed record {{typeName}}Data(
                double PeakScale,
                double LiftPx,
                double RingMaxRadiusPx,
                ColorRgba AccentColor,
                ImmutableArray<GlowValue> GlowTable) : PreparedEffect;

            public sealed class {{typeName}} : IPureKaraokeEffect<{{typeName}}Data>, IPureVisualEffect<{{typeName}}Data>
            {
                private const int GlowSteps = 32;
                private const long EnterDurationUs = 360_000L;
                private static readonly OutputId RingsOutput = new("rings");
                private static readonly OutputId SparksOutput = new("sparks");

                public {{typeName}}Data Declare(DeclareContext source)
                {
                    double peakScale = source.Parameters.GetNumber("peakScale");
                    double liftPx = source.Parameters.GetNumber("liftPx");
                    double ringMaxRadiusPx = source.Parameters.GetNumber("ringMaxRadiusPx");
                    double glowBlurPx = source.Parameters.GetNumber("glowBlurPx");
                    double glowOpacity = source.Parameters.GetNumber("glowOpacity");
                    ColorRgba accentColor = source.Parameters.GetColor("accentColor");

                    ImmutableArray<GlowValue> glowTable = ImmutableArray<GlowValue>.Empty;
                    if (glowBlurPx > 0.0 && glowOpacity > 0.0)
                    {
                        var builder = ImmutableArray.CreateBuilder<GlowValue>(GlowSteps + 1);
                        for (int i = 0; i <= GlowSteps; i++)
                        {
                            double t = i / (double)GlowSteps;
                            builder.Add(new GlowValue(accentColor, Math.Clamp(glowOpacity * t, 0.0, 1.0), glowBlurPx, spreadPx: 1.5 * t));
                        }
                        glowTable = builder.MoveToImmutable();
                    }

                    return new {{typeName}}Data(peakScale, liftPx, ringMaxRadiusPx, accentColor, glowTable)
                    {
                        VisualOutputs =
                        [
                            new VisualOutputDeclaration(RingsOutput, VisualPrimitiveKind.Segments, OverlayLayer.BehindText),
                            new VisualOutputDeclaration(SparksOutput, VisualPrimitiveKind.Dots, OverlayLayer.AboveText),
                        ],
                    };
                }

                public void Evaluate(in TextFrame frame, {{typeName}}Data data, TextOutput output)
                {
                    var tokens = frame.Presentations.TokensInBinding;
                    var loads = frame.LineLoads;
                    var geometries = frame.Geometry;

                    for (int i = 0; i < tokens.Length; i++)
                    {
                        var token = tokens[i];
                        TextLineLoad? load = null;
                        for (int l = 0; l < loads.Length; l++)
                        {
                            if (loads[l].Line.BindingId == token.BindingId)
                            {
                                load = loads[l];
                                break;
                            }
                        }

                        if (load is { Phase: TextLinePhase.ExitReplica })
                        {
                            double u = Math.Clamp(load.ExitProgress, 0.0, 1.0);
                            double alpha = Math.Clamp(1.0 - u * u, 0.0, 1.0);
                            output.MultiplyOpacity(token.WithRuby, alpha);
                            output.AppendTransform(token.WithRuby, Affine2.Translation(16.0 * u, 14.0 * u));
                            continue;
                        }

                        SourcePresentationLoad? pres = frame.Indexes.Presentations.Get(token.BindingId);
                        long revealUs = pres?.RevealTimeUs ?? 0L;
                        long enterElapsed = frame.TimeUs - revealUs;
                        if (enterElapsed < EnterDurationUs)
                        {
                            double u = Math.Clamp(enterElapsed / (double)EnterDurationUs, 0.0, 1.0);
                            double ease = Curves.EaseOut(u);
                            output.MultiplyOpacity(token.WithRuby, ease);
                            output.AppendTransform(token.WithRuby, Affine2.Translation(0.0, 18.0 * (1.0 - ease)));
                        }

                        if (!token.Performance.IsCurrent || token.Performance.Progress is not { } progress)
                            continue;

                        double envelope = Math.Sin(Math.Clamp(progress, 0.0, 1.0) * Math.PI);
                        if (envelope <= 1e-4)
                            continue;

                        for (int g = 0; g < geometries.Length; g++)
                        {
                            var geometry = geometries[g];
                            if (geometry.WithRuby != token.WithRuby || !geometry.BaseGeometry.CanTransformIndependently)
                                continue;

                            double scale = Math.Max(0.05, 1.0 + (data.PeakScale - 1.0) * envelope);
                            Point2 pivot = geometry.BaseGeometry.AdvanceBounds.Center;
                            output.AppendTransform(token.WithRuby,
                                Affine2.Translation(0.0, -data.LiftPx * envelope).Compose(Affine2.ScaleAt(scale, pivot)));

                            if (!data.GlowTable.IsEmpty)
                            {
                                int bucket = Math.Clamp((int)Math.Round(envelope * GlowSteps), 1, GlowSteps);
                                output.SetGlow(token.WithRuby, TextState.Sung, data.GlowTable[bucket]);
                            }
                            break;
                        }
                    }
                }

                public void EvaluateVisuals(in VisualFrame frame, {{typeName}}Data data, VisualOutput output)
                {
                    var tokens = frame.FinalGeometry.Presentations.TokensInBinding;
                    var geoms = frame.FinalGeometry.Tokens;
                    var rings = ImmutableArray.CreateBuilder<Segment>();
                    var sparks = ImmutableArray.CreateBuilder<Dot>();

                    if (data.RingMaxRadiusPx > 1.0)
                    {
                        for (int i = 0; i < tokens.Length; i++)
                        {
                            var token = tokens[i];
                            if (!token.Performance.IsCurrent || token.Performance.Progress is not { } progress)
                                continue;

                            double u = Math.Clamp(progress, 0.0, 1.0);
                            double alpha = Math.Clamp((1.0 - u) * 0.85 * data.AccentColor.Alpha, 0.0, 1.0);
                            if (alpha <= 0.01)
                                continue;

                            for (int g = 0; g < geoms.Length; g++)
                            {
                                if (geoms[g].WithRuby != token.WithRuby)
                                    continue;

                                Point2 center = geoms[g].BaseGeometry.MapPoint(geoms[g].BaseGeometry.AdvanceBounds.Center);
                                double radius = 14.0 + data.RingMaxRadiusPx * Curves.EaseOut(u);
                                ColorRgba ringColor = new(data.AccentColor.Red, data.AccentColor.Green, data.AccentColor.Blue, alpha);
                                const int segCount = 24;
                                for (int s = 0; s < segCount; s++)
                                {
                                    double a0 = s * (Math.PI * 2.0 / segCount);
                                    double a1 = (s + 1) * (Math.PI * 2.0 / segCount);
                                    rings.Add(new Segment(
                                        new Point2(center.X + Math.Cos(a0) * radius, center.Y + Math.Sin(a0) * radius),
                                        new Point2(center.X + Math.Cos(a1) * radius, center.Y + Math.Sin(a1) * radius),
                                        2.2,
                                        ringColor));
                                }
                                for (int k = 0; k < 4; k++)
                                {
                                    double angle = k * (Math.PI * 0.5) + u * 1.4;
                                    double dist = radius * (0.75 + 0.35 * frame.Random.GetUnitDouble("spark", (ulong)(i * 8 + k)));
                                    sparks.Add(new Dot(
                                        new Point2(center.X + Math.Cos(angle) * dist, center.Y + Math.Sin(angle) * dist - 10.0 * u),
                                        2.6 * (1.0 - 0.5 * u),
                                        ringColor));
                                }
                                break;
                            }
                        }
                    }

                    output.DrawSegments(RingsOutput, rings.Count == 0 ? ImmutableArray<Segment>.Empty : rings.ToImmutable(), OverlayLayer.BehindText);
                    output.DrawDots(SparksOutput, sparks.Count == 0 ? ImmutableArray<Dot>.Empty : sparks.ToImmutable(), OverlayLayer.AboveText);
                }
            }
            """;

        string manifest = $$"""
            {
              "packageVersion": {{EffectPackageProfiles.V2.PackageVersion}},
              "packageId": {{JsonSerializer.Serialize(packageId)}},
              "name": {{JsonSerializer.Serialize(displayName)}},
              "version": "1.0.0",
              "sdkVersion": "{{EffectPackageProfiles.V2.SdkVersion}}",
              "shaderProfile": "{{EffectPackageProfiles.V2.ShaderProfile}}",
              "files": [
                { "path": "src/{{typeName}}.cs", "role": "csharp", "sha256": "" },
                { "path": "README.md", "role": "asset", "sha256": "" }
              ],
              "parameters": [
                { "id": "peakScale", "type": "number", "label": "峰值缩放", "default": 1.18, "min": 1.0, "max": 2.0 },
                { "id": "liftPx", "type": "number", "label": "上浮像素", "default": 10.0, "min": -40.0, "max": 60.0, "unit": "px" },
                { "id": "ringMaxRadiusPx", "type": "number", "label": "波纹最大半径", "default": 56.0, "min": 0.0, "max": 180.0, "unit": "px" },
                { "id": "glowBlurPx", "type": "number", "label": "辉光半径", "default": 14.0, "min": 0.0, "max": 48.0, "unit": "px" },
                { "id": "glowOpacity", "type": "number", "label": "辉光不透明度", "default": 0.85, "min": 0.0, "max": 1.0 },
                { "id": "accentColor", "type": "color", "label": "主光效颜色", "default": { "r": 0.42, "g": 0.92, "b": 0.90, "a": 1.0 } }
              ],
              "exports": [
                {
                  "id": "{{slug}}",
                  "kind": "controller",
                  "name": {{JsonSerializer.Serialize(displayName)}},
                  "entryType": "{{typeName}}",
                  "parameters": ["peakScale", "liftPx", "ringMaxRadiusPx", "glowBlurPx", "glowOpacity", "accentColor"],
                  "bindingKinds": ["project", "branch", "lines", "tokens", "clips", "node"],
                  "outputs": [
                    { "id": "transform", "kind": "VisualTransform", "target": "tokenFamily", "requires": [], "dependsOn": [] },
                    { "id": "style", "kind": "StyleModulation", "target": "tokenFamily", "requires": [], "dependsOn": [] },
                    { "id": "rings", "kind": "Overlay", "target": "canvas", "requires": ["visuals.segments"], "dependsOn": [] },
                    { "id": "sparks", "kind": "Overlay", "target": "canvas", "requires": ["visuals.dots"], "dependsOn": [] }
                  ]
                }
              ],
              "requires": ["token.affine", "token.opacity", "style.glow", "line.exit", "visuals.segments", "visuals.dots"],
              "lineExit": { "durationUs": 1100000 },
              "emitters": []
            }
            """;

        string readme = $"# {displayName}\n\nSDK v2 复合动画模板（行浮现入场 + 逐字放大辉光 + 画布晚期绘制圆环/微粒 + `lineExit` 退场）。\n";
        return new()
        {
            [$"src/{typeName}.cs"] = cs + "\n",
            ["manifest.json"] = manifest + "\n",
            ["README.md"] = readme,
        };
    }
}
