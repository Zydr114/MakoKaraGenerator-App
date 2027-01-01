using System.Text.Json;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Application;

public static partial class EffectPackageScaffold
{
    private static Dictionary<string, string> BuildMaterialTemplate(string packageId, string slug, string displayName)
    {
        string sksl = """
            uniform shader background;
            uniform shader coverage;
            layout(color) uniform float4 tintColor;
            uniform float tintStrength;
            uniform float opacity;

            half4 main(float2 coord) {
                half cov = coverage.eval(coord).a;
                if (cov <= 0.001) {
                    return half4(0.0);
                }
                half4 bg = background.eval(coord);
                half3 bgRgb = bg.a > 0.001 ? clamp(bg.rgb / bg.a, 0.0, 1.0) : half3(0.85, 0.92, 1.0);
                half3 mixed = mix(bgRgb, half3(tintColor.rgb), half(clamp(tintStrength, 0.0, 1.0)));
                half alpha = clamp(cov * half(opacity), 0.0, 1.0);
                return half4(mixed * alpha, alpha);
            }
            """;

        string program = $$"""
            {
              "programVersion": 1,
              "source": "shaders/{{slug}}.sksl",
              "profile": "skia-raster-3.119.4-v1",
              "uniforms": [
                { "name": "tintColor", "type": "color" },
                { "name": "tintStrength", "type": "float" },
                { "name": "opacity", "type": "float" }
              ],
              "children": [
                { "name": "background", "type": "color" },
                { "name": "coverage", "type": "coverage" }
              ]
            }
            """;

        string graph = $$"""
            {
              "graphVersion": 1,
              "id": "{{slug}}",
              "inputs": [
                {
                  "id": "coverage",
                  "source": "TargetRegionCoverage",
                  "type": "coverage",
                  "availability": "required",
                  "backgroundRequirement": "none",
                  "space": "canvas",
                  "capture": {
                    "includeRuby": true,
                    "includeStroke": true,
                    "includeShadow": false,
                    "includeGlow": false,
                    "includeDescendantGroups": false,
                    "includeOwnedOverlay": false,
                    "region": "materialRegion"
                  }
                },
                {
                  "id": "background",
                  "source": "parameter:backdropSource",
                  "choices": {
                    "media": "BackgroundMedia",
                    "below": "BackdropBelow"
                  },
                  "type": "color",
                  "availability": "optional",
                  "backgroundRequirement": "media",
                  "space": "canvas"
                }
              ],
              "parameters": ["backdropSource", "blurPx", "tintColor", "tintStrength", "opacity"],
              "nodes": [
                {
                  "id": "blur",
                  "op": "Blur",
                  "input": "input:background",
                  "sigmaPx": "parameter:blurPx",
                  "bounds": {
                    "expandPx": "ceil(3 * parameter:blurPx)",
                    "maxExpandPx": 72,
                    "maxSampleOffsetPx": 72
                  },
                  "edge": "clamp"
                },
                {
                  "id": "glass",
                  "op": "RuntimeShader",
                  "program": "shaders/{{slug}}.program.json",
                  "children": {
                    "background": "node:blur",
                    "coverage": "input:coverage"
                  },
                  "uniforms": {
                    "tintColor": "parameter:tintColor",
                    "tintStrength": "parameter:tintStrength",
                    "opacity": "parameter:opacity"
                  },
                  "outputType": "color",
                  "bounds": { "expandPx": 0, "maxExpandPx": 0, "maxSampleOffsetPx": 0 },
                  "edge": "transparent"
                }
              ],
              "output": "node:glass",
              "anchorMode": "ColorOnly",
              "bounds": { "space": "canvas", "source": "targetRegion", "maxExpandPx": 80 },
              "composite": { "mode": "sourceOver" }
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
                { "path": "graphs/{{slug}}.graph.json", "role": "graph", "sha256": "" },
                { "path": "shaders/{{slug}}.program.json", "role": "shaderProgram", "sha256": "" },
                { "path": "shaders/{{slug}}.sksl", "role": "shader", "sha256": "" },
                { "path": "README.md", "role": "asset", "sha256": "" }
              ],
              "parameters": [
                {
                  "id": "backdropSource",
                  "type": "enum",
                  "label": "采样来源",
                  "default": "media",
                  "values": [
                    { "value": "media", "label": "底层背景媒体" },
                    { "value": "below", "label": "下层合成画面" }
                  ]
                },
                { "id": "blurPx", "type": "number", "label": "模糊半径", "default": 12.0, "min": 0.0, "max": 24.0, "unit": "px" },
                { "id": "tintColor", "type": "color", "label": "染色", "default": { "r": 0.88, "g": 0.95, "b": 1.0, "a": 1.0 } },
                { "id": "tintStrength", "type": "number", "label": "染色权重", "default": 0.35, "min": 0.0, "max": 1.0 },
                { "id": "opacity", "type": "number", "label": "不透明度", "default": 0.9, "min": 0.0, "max": 1.0 }
              ],
              "exports": [
                {
                  "id": "{{slug}}",
                  "kind": "material",
                  "name": {{JsonSerializer.Serialize(displayName)}},
                  "graph": "graphs/{{slug}}.graph.json",
                  "parameters": ["backdropSource", "blurPx", "tintColor", "tintStrength", "opacity"],
                  "regions": ["fill", "stroke"],
                  "coverageMode": "masked",
                  "fallback": {
                    "kind": "gradient",
                    "gradient": {
                      "kind": "Linear",
                      "angleDegrees": 135,
                      "centerX": 0.5,
                      "centerY": 0.5,
                      "radiusX": 0.5,
                      "radiusY": 0.5,
                      "coordinateSpace": "Line",
                      "colorSpace": "LinearRgb",
                      "huePath": "Shorter",
                      "stops": [
                        { "offset": 0, "color": "#E8F4FFF0" },
                        { "offset": 1, "color": "#B8D4F5E0" }
                      ]
                    }
                  },
                  "outputs": [
                    {
                      "id": "color",
                      "kind": "ImageGraph",
                      "target": "region",
                      "requires": [],
                      "dependsOn": [],
                      "bypass": { "kind": "materialFallback", "mapping": "identity" }
                    }
                  ]
                }
              ],
              "requires": [],
              "lineExit": { "durationUs": 0 },
              "emitters": []
            }
            """;

        string readme = $"# {displayName}\n\nSDK v2 玻璃模糊材质包模板（支持透明导出渐变回退）。\n";
        return new()
        {
            [$"graphs/{slug}.graph.json"] = graph + "\n",
            [$"shaders/{slug}.program.json"] = program + "\n",
            [$"shaders/{slug}.sksl"] = sksl + "\n",
            ["manifest.json"] = manifest + "\n",
            ["README.md"] = readme,
        };
    }
}
