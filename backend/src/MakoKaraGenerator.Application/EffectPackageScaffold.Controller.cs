using System.Text.Json;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Application;

public static partial class EffectPackageScaffold
{
    private static Dictionary<string, string> BuildControllerTemplate(string packageId, string slug, string typeName, string displayName)
    {
        string cs = $$"""
            using System;
            using System.Collections.Immutable;
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;

            public sealed record {{typeName}}Data(
                double PeakScale,
                double LiftPx,
                ImmutableArray<GlowValue> GlowTable) : PreparedEffect;

            public sealed class {{typeName}} : IPureKaraokeEffect<{{typeName}}Data>
            {
                private const int GlowSteps = 32;

                public {{typeName}}Data Declare(DeclareContext source)
                {
                    double peakScale = source.Parameters.GetNumber("peakScale");
                    double liftPx = source.Parameters.GetNumber("liftPx");
                    double glowBlurPx = source.Parameters.GetNumber("glowBlurPx");
                    double glowOpacity = source.Parameters.GetNumber("glowOpacity");
                    ColorRgba glowColor = source.Parameters.GetColor("glowColor");

                    ImmutableArray<GlowValue> glowTable = ImmutableArray<GlowValue>.Empty;
                    if (glowBlurPx > 0.0 && glowOpacity > 0.0)
                    {
                        var builder = ImmutableArray.CreateBuilder<GlowValue>(GlowSteps + 1);
                        for (int i = 0; i <= GlowSteps; i++)
                        {
                            double t = i / (double)GlowSteps;
                            double opacity = Math.Clamp(glowOpacity * t, 0.0, 1.0);
                            builder.Add(new GlowValue(glowColor, opacity, glowBlurPx, spreadPx: 1.5 * t));
                        }
                        glowTable = builder.MoveToImmutable();
                    }

                    return new(peakScale, liftPx, glowTable);
                }

                public void Evaluate(in TextFrame frame, {{typeName}}Data data, TextOutput output)
                {
                    var tokens = frame.Presentations.TokensInBinding;
                    var geometries = frame.Geometry;

                    for (int i = 0; i < tokens.Length; i++)
                    {
                        var token = tokens[i];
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
                            Affine2 transform = Affine2.Translation(0.0, -data.LiftPx * envelope)
                                .Compose(Affine2.ScaleAt(scale, pivot));
                            output.AppendTransform(token.WithRuby, transform);

                            if (!data.GlowTable.IsEmpty)
                            {
                                int bucket = Math.Clamp((int)Math.Round(envelope * GlowSteps), 1, GlowSteps);
                                output.SetGlow(token.WithRuby, TextState.Sung, data.GlowTable[bucket]);
                            }
                            break;
                        }
                    }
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
                {
                  "path": "src/{{typeName}}.cs",
                  "role": "csharp",
                  "sha256": ""
                },
                {
                  "path": "README.md",
                  "role": "asset",
                  "sha256": ""
                }
              ],
              "parameters": [
                {
                  "id": "peakScale",
                  "type": "number",
                  "label": "峰值缩放",
                  "default": 1.24,
                  "min": 1.0,
                  "max": 2.2
                },
                {
                  "id": "liftPx",
                  "type": "number",
                  "label": "上浮像素",
                  "default": 10.0,
                  "min": -60.0,
                  "max": 80.0,
                  "unit": "px"
                },
                {
                  "id": "glowBlurPx",
                  "type": "number",
                  "label": "辉光半径",
                  "default": 14.0,
                  "min": 0.0,
                  "max": 48.0,
                  "unit": "px"
                },
                {
                  "id": "glowOpacity",
                  "type": "number",
                  "label": "辉光不透明度",
                  "default": 0.85,
                  "min": 0.0,
                  "max": 1.0
                },
                {
                  "id": "glowColor",
                  "type": "color",
                  "label": "辉光颜色",
                  "default": { "r": 1.0, "g": 0.52, "b": 0.78, "a": 1.0 }
                }
              ],
              "exports": [
                {
                  "id": "{{slug}}",
                  "kind": "controller",
                  "name": {{JsonSerializer.Serialize(displayName)}},
                  "entryType": "{{typeName}}",
                  "parameters": ["peakScale", "liftPx", "glowBlurPx", "glowOpacity", "glowColor"],
                  "bindingKinds": ["project", "branch", "lines", "tokens", "clips", "node"],
                  "outputs": [
                    { "id": "transform", "kind": "VisualTransform", "target": "tokenFamily", "requires": [], "dependsOn": [] },
                    { "id": "glow", "kind": "StyleModulation", "target": "tokenFamily", "requires": [], "dependsOn": [] }
                  ]
                }
              ],
              "requires": ["token.affine", "style.glow"],
              "lineExit": { "durationUs": 0 },
              "emitters": []
            }
            """;

        string readme = $"# {displayName}\n\nSDK v2 控制器效果包模板（逐字柔和缩放、上浮与辉光）。\n";
        return new()
        {
            [$"src/{typeName}.cs"] = cs + "\n",
            ["manifest.json"] = manifest + "\n",
            ["README.md"] = readme,
        };
    }
}
