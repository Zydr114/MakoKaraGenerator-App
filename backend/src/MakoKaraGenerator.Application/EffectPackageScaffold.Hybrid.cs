using System.Text.Json;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Application;

public static partial class EffectPackageScaffold
{
    private static Dictionary<string, string> BuildHybridTemplate(string packageId, string slug, string typeName, string displayName)
    {
        string cs = $$"""
            using System;
            using System.Collections.Immutable;
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;

            public sealed record {{typeName}}Data(
                double MaxBlurSigmaPx,
                double LiftPx,
                ImmutableArray<GraphBindingValue> BlurTable) : PreparedEffect;

            public sealed class {{typeName}} : IPureKaraokeEffect<{{typeName}}Data>
            {
                private const int TableSteps = 32;

                public {{typeName}}Data Declare(DeclareContext source)
                {
                    double maxSigma = Math.Clamp(source.Parameters.GetNumber("maxBlurSigmaPx"), 0.0, 24.0);
                    double liftPx = source.Parameters.GetNumber("liftPx");
                    GraphHandle graph = source.Resources.GetGraph("token-blur");
                    Rect2 canvasBounds = new(0.0, 0.0, source.CanvasSize.X, source.CanvasSize.Y);
                    var fitTransform = new GraphTransformValues(
                        [new("fit", new GraphTransformValue(Affine2.Identity, canvasBounds))]);

                    var tableBuilder = ImmutableArray.CreateBuilder<GraphBindingValue>(TableSteps + 1);
                    for (int i = 0; i <= TableSteps; i++)
                    {
                        double sigma = maxSigma * (i / (double)TableSteps);
                        var p = new ParameterValues([new("blurSigmaPx", new ParameterValue.Number(sigma))]);
                        tableBuilder.Add(new GraphBindingValue(graph, p, GraphUniformValues.Empty, fitTransform));
                    }

                    return new(maxSigma, liftPx, tableBuilder.MoveToImmutable());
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

                        double pulse = Math.Sin(Math.Clamp(progress, 0.0, 1.0) * Math.PI);
                        if (pulse <= 1e-4)
                            continue;

                        for (int g = 0; g < geometries.Length; g++)
                        {
                            var geometry = geometries[g];
                            if (geometry.WithRuby != token.WithRuby || !geometry.BaseGeometry.CanTransformIndependently)
                                continue;

                            output.AppendTransform(token.WithRuby, Affine2.Translation(0.0, -data.LiftPx * pulse));
                            int bucket = Math.Clamp((int)Math.Round(pulse * TableSteps), 0, TableSteps);
                            if (bucket > 0 && data.MaxBlurSigmaPx > 0.0)
                                output.BindGraph(token.WithRuby, data.BlurTable[bucket]);
                            break;
                        }
                    }
                }
            }
            """;

        string graph = """
            {
              "graphVersion": 1,
              "id": "token-blur",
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
                }
              ],
              "parameters": ["blurSigmaPx"],
              "nodes": [
                {
                  "id": "blur",
                  "op": "Blur",
                  "input": "input:original",
                  "sigmaPx": "parameter:blurSigmaPx",
                  "bounds": {
                    "expandPx": "ceil(3 * parameter:blurSigmaPx)",
                    "maxExpandPx": 72,
                    "maxSampleOffsetPx": 72
                  },
                  "edge": "transparent"
                },
                {
                  "id": "fit",
                  "op": "Transform",
                  "input": "node:blur",
                  "matrix": [1, 0, 0, 1, 0, 0],
                  "outputBounds": [0, 0, 1, 1],
                  "bounds": { "expandPx": 0, "maxExpandPx": 0, "maxSampleOffsetPx": 0 },
                  "edge": "transparent"
                }
              ],
              "output": "node:fit",
              "anchorMode": "ColorOnly",
              "bounds": { "space": "canvas", "source": "targetRegion", "maxExpandPx": 72 },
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
                { "path": "src/{{typeName}}.cs", "role": "csharp", "sha256": "" },
                { "path": "graphs/token-blur.graph.json", "role": "graph", "sha256": "" },
                { "path": "README.md", "role": "asset", "sha256": "" }
              ],
              "parameters": [
                { "id": "maxBlurSigmaPx", "type": "number", "label": "最大模糊半径", "default": 5.0, "min": 0.0, "max": 24.0, "unit": "px" },
                { "id": "blurSigmaPx", "type": "number", "label": "图节点模糊半径", "default": 0.0, "min": 0.0, "max": 24.0, "unit": "px" },
                { "id": "liftPx", "type": "number", "label": "上浮像素", "default": 12.0, "min": -60.0, "max": 80.0, "unit": "px" }
              ],
              "exports": [
                {
                  "id": "{{slug}}",
                  "kind": "controller",
                  "name": {{JsonSerializer.Serialize(displayName)}},
                  "entryType": "{{typeName}}",
                  "parameters": ["maxBlurSigmaPx", "liftPx"],
                  "bindingKinds": ["project", "branch", "lines", "tokens", "clips", "node"],
                  "outputs": [
                    { "id": "transform", "kind": "VisualTransform", "target": "tokenFamily", "requires": [], "dependsOn": [] },
                    { "id": "blur", "kind": "ImageGraph", "target": "tokenFamily", "requires": [], "dependsOn": [] }
                  ]
                },
                {
                  "id": "token-blur",
                  "kind": "graph",
                  "name": "字族高斯模糊",
                  "graph": "graphs/token-blur.graph.json",
                  "parameters": ["blurSigmaPx"],
                  "bindingKinds": ["project", "branch", "lines", "tokens", "clips", "node"],
                  "outputs": [
                    { "id": "blur", "kind": "ImageGraph", "target": "tokenFamily", "requires": [], "dependsOn": [] }
                  ]
                }
              ],
              "requires": ["token.affine", "image.graph"],
              "lineExit": { "durationUs": 0 },
              "emitters": []
            }
            """;

        string readme = $"# {displayName}\n\nSDK v2 混合包模板（C# 控制器 + 局部字族 `BindGraph` 防裁切 `fit` 节点 + 零分配查找表）。\n";
        return new()
        {
            [$"src/{typeName}.cs"] = cs + "\n",
            ["graphs/token-blur.graph.json"] = graph + "\n",
            ["manifest.json"] = manifest + "\n",
            ["README.md"] = readme,
        };
    }
}
