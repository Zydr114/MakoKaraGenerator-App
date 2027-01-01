using System.Text.Json;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Application;

public static partial class EffectPackageScaffold
{
    private static Dictionary<string, string> BuildGraphTemplate(string packageId, string slug, string displayName)
    {
        string sksl = """
            uniform shader original;
            uniform shader bloom;
            uniform float bloomStrength;
            layout(color) uniform float4 tintColor;

            half4 main(float2 coord) {
                half4 baseColor = original.eval(coord);
                half4 glow = bloom.eval(coord);
                half3 glowRgb = glow.rgb * half3(tintColor.rgb) * half(bloomStrength);
                half glowAlpha = clamp(glow.a * half(tintColor.a) * half(bloomStrength), 0.0, 1.0);
                half outAlpha = clamp(baseColor.a + glowAlpha * (1.0 - baseColor.a), 0.0, 1.0);
                half3 outRgb = clamp(baseColor.rgb + glowRgb, 0.0, outAlpha);
                return half4(outRgb, outAlpha);
            }
            """;

        string program = $$"""
            {
              "programVersion": 1,
              "source": "shaders/{{slug}}.sksl",
              "profile": "skia-raster-3.119.4-v1",
              "uniforms": [
                { "name": "bloomStrength", "type": "float" },
                { "name": "tintColor", "type": "color" }
              ],
              "children": [
                { "name": "original", "type": "color" },
                { "name": "bloom", "type": "color" }
              ]
            }
            """;

        string graph = $$"""
            {
              "graphVersion": 1,
              "id": "{{slug}}",
              "inputs": [
                {
                  "id": "original",
                  "source": "TargetColor",
                  "type": "color",
                  "availability": "required",
                  "backgroundRequirement": "none",
                  "space": "canvas",
                  "capture": {
                    "includeRuby": true,
                    "includeStroke": true,
                    "includeShadow": true,
                    "includeGlow": true,
                    "includeDescendantGroups": false,
                    "includeOwnedOverlay": false,
                    "region": "fillAndStroke"
                  }
                },
                {
                  "id": "sung",
                  "source": "SungCoverage",
                  "type": "coverage",
                  "availability": "required",
                  "backgroundRequirement": "none",
                  "space": "canvas",
                  "capture": {
                    "includeRuby": true,
                    "includeStroke": false,
                    "includeShadow": false,
                    "includeGlow": false,
                    "includeDescendantGroups": false,
                    "includeOwnedOverlay": false,
                    "region": "fill"
                  }
                }
              ],
              "parameters": ["bloomSigmaPx", "bloomStrength", "tintColor"],
              "nodes": [
                {
                  "id": "sungOnly",
                  "op": "Mask",
                  "color": "input:original",
                  "coverage": "input:sung",
                  "bounds": { "expandPx": 0, "maxExpandPx": 0, "maxSampleOffsetPx": 0 },
                  "edge": "transparent"
                },
                {
                  "id": "bloom",
                  "op": "Blur",
                  "input": "node:sungOnly",
                  "sigmaPx": "parameter:bloomSigmaPx",
                  "bounds": {
                    "expandPx": "ceil(3 * parameter:bloomSigmaPx)",
                    "maxExpandPx": 48,
                    "maxSampleOffsetPx": 48
                  },
                  "edge": "transparent"
                },
                {
                  "id": "compose",
                  "op": "RuntimeShader",
                  "program": "shaders/{{slug}}.program.json",
                  "children": {
                    "original": "input:original",
                    "bloom": "node:bloom"
                  },
                  "uniforms": {
                    "bloomStrength": "parameter:bloomStrength",
                    "tintColor": "parameter:tintColor"
                  },
                  "outputType": "color",
                  "bounds": { "expandPx": 0, "maxExpandPx": 0, "maxSampleOffsetPx": 0 },
                  "edge": "transparent"
                }
              ],
              "output": "node:compose",
              "anchorMode": "ColorOnly",
              "bounds": { "space": "canvas", "source": "targetRegion", "maxExpandPx": 56 },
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
                { "id": "bloomSigmaPx", "type": "number", "label": "辉光扩散半径", "default": 10.0, "min": 0.0, "max": 16.0, "unit": "px" },
                { "id": "bloomStrength", "type": "number", "label": "辉光强度", "default": 0.9, "min": 0.0, "max": 2.0 },
                { "id": "tintColor", "type": "color", "label": "辉光染色", "default": { "r": 0.55, "g": 0.88, "b": 1.0, "a": 1.0 } }
              ],
              "exports": [
                {
                  "id": "{{slug}}",
                  "kind": "graph",
                  "name": {{JsonSerializer.Serialize(displayName)}},
                  "graph": "graphs/{{slug}}.graph.json",
                  "parameters": ["bloomSigmaPx", "bloomStrength", "tintColor"],
                  "bindingKinds": ["project", "branch", "lines", "clips", "node"],
                  "outputs": [
                    { "id": "line-color", "kind": "ImageGraph", "target": "line", "requires": [], "dependsOn": [] }
                  ]
                }
              ],
              "requires": ["image.graph"],
              "lineExit": { "durationUs": 0 },
              "emitters": []
            }
            """;

        string readme = $"# {displayName}\n\n零 C# 纯 ImageGraph + SkSL 已唱辉光模板。\n";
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
