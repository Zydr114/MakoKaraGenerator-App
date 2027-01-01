using System.Text;
using System.Text.RegularExpressions;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.MkfxCli.Verification;

namespace MakoKaraGenerator.MkfxCli.Commands;

internal static class InitCommand
{
    private static readonly HashSet<string> Flags = ["flat", "force", "json", "quiet", "verbose", "help"];
    private static readonly HashSet<string> ValueOptions = ["template", "id", "name"];

    internal static int Run(ReadOnlySpan<string> args)
    {
        var parsed = ParsedArgs.Parse(args, Flags, ValueOptions,
            new Dictionary<string, string> { ["h"] = "help", ["q"] = "quiet", ["t"] = "template" });
        if (parsed.HasFlag("help"))
        {
            Console.WriteLine("""
                用法：mkfx init <目标目录> [--template controller|visual|graph|material|hybrid] [--id <packageId>] [--name <显示名>] [--flat] [--force] [--json]

                生成可直接通过编译准入与 Vulkan 渲染验证的 SDK v2 效果包骨架。
                生成 verify.json 时，按包 ID 选取背景写入首个变体的 preview.background。验证基准背景保持不变。
                  -t, --template  模板类型：controller（默认）、visual（含画布晚期绘制与 lineExit）、graph、material、hybrid
                  --id            manifest.json 中的 packageId（默认按目录名生成 author.<slug>）
                  --name          显示名称（默认取目录名）
                  --flat          直接写入 <目标目录>/manifest.json；默认使用 <目标目录>/{package/, verify.json} 隔离结构
                  --force         允许写入非空目录
                """);
            return ExitCodes.Success;
        }

        if (parsed.Positionals.Count != 1)
            throw new CliUsageException("请指定目标目录。用法：mkfx init <目标目录> [--template controller|visual|graph|material|hybrid]");

        string template = (parsed.GetOption("template") ?? "controller").ToLowerInvariant();
        if (template is not ("controller" or "visual" or "graph" or "material" or "hybrid"))
            throw new CliUsageException($"不支持的模板类型：{template}（支持 controller / visual / graph / material / hybrid）。");

        bool flat = parsed.HasFlag("flat");
        bool force = parsed.HasFlag("force");
        var output = new CliOutput(parsed.HasFlag("json"), parsed.HasFlag("quiet"), parsed.HasFlag("verbose"));

        string rootDir = Path.GetFullPath(parsed.Positionals[0]);
        if (Directory.Exists(rootDir) && Directory.EnumerateFileSystemEntries(rootDir).Any() && !force)
            throw new CliUsageException($"目标目录非空：{rootDir}（如需覆写请添加 --force）。");

        string folderName = Path.GetFileName(rootDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
        string slug = ToKebabSlug(folderName);
        string typeName = ToPascalIdentifier(folderName);
        string packageId = parsed.GetOption("id") ?? $"author.{slug}";
        string displayName = parsed.GetOption("name") ?? folderName;

        string packageDir = flat ? rootDir : Path.Combine(rootDir, "package");
        Directory.CreateDirectory(packageDir);

        Dictionary<string, string> files = template switch
        {
            "controller" => BuildControllerTemplate(packageId, slug, typeName, displayName),
            "visual" => BuildVisualTemplate(packageId, slug, typeName, displayName),
            "graph" => BuildGraphTemplate(packageId, slug, displayName),
            "material" => BuildMaterialTemplate(packageId, slug, displayName),
            "hybrid" => BuildHybridTemplate(packageId, slug, typeName, displayName),
            _ => throw new InvalidOperationException(),
        };

        foreach ((string relPath, string content) in files)
        {
            string full = Path.Combine(packageDir, relPath.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(full)!);
            File.WriteAllText(full, content, new UTF8Encoding(false));
        }

        var refresh = ManifestHelper.Refresh(packageDir, writeChanges: true);
        if (refresh.Problems.Count > 0)
            throw new InvalidOperationException("模板生成后摘要刷新失败：" + string.Join("; ", refresh.Problems));

        string? verifyJsonPath = null;
        if (!flat)
        {
            verifyJsonPath = Path.Combine(rootDir, "verify.json");
            File.WriteAllText(verifyJsonPath, BuildStarterVerifyJson(slug, template, packageId), new UTF8Encoding(false));
        }

        if (output.JsonMode)
        {
            output.WriteJson(new
            {
                ok = true,
                template,
                rootDir,
                packageDir,
                verifyJsonPath,
                packageId,
                exportId = slug,
                files = files.Keys.Order(StringComparer.Ordinal).ToArray(),
            });
        }
        else
        {
            output.Info($"已创建 {template} 效果包骨架：{rootDir}");
            output.Info($"  PackageDir : {packageDir}");
            if (verifyJsonPath is not null)
                output.Info($"  VerifyJson : {verifyJsonPath}");
            output.Info($"  PackageId  : {packageId}  (exportId={slug})");
            output.Info($"下一步：mkfx check --compile \"{rootDir}\" && mkfx verify \"{rootDir}\"");
        }

        return ExitCodes.Success;
    }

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
              "packageVersion": 3,
              "packageId": "{{packageId}}",
              "name": "{{EscapeJson(displayName)}}",
              "version": "1.0.0",
              "sdkVersion": "{{EffectPackageProfiles.V2.SdkVersion}}",
              "shaderProfile": "skia-ganesh-3.119.4-v2",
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
                  "name": "{{EscapeJson(displayName)}}",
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
              "packageVersion": 3,
              "packageId": "{{packageId}}",
              "name": "{{EscapeJson(displayName)}}",
              "version": "1.0.0",
              "sdkVersion": "{{EffectPackageProfiles.V2.SdkVersion}}",
              "shaderProfile": "skia-ganesh-3.119.4-v2",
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
                  "name": "{{EscapeJson(displayName)}}",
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
              "packageVersion": 3,
              "packageId": "{{packageId}}",
              "name": "{{EscapeJson(displayName)}}",
              "version": "1.0.0",
              "sdkVersion": "{{EffectPackageProfiles.V2.SdkVersion}}",
              "shaderProfile": "skia-ganesh-3.119.4-v2",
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
                  "name": "{{EscapeJson(displayName)}}",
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
              "packageVersion": 3,
              "packageId": "{{packageId}}",
              "name": "{{EscapeJson(displayName)}}",
              "version": "1.0.0",
              "sdkVersion": "{{EffectPackageProfiles.V2.SdkVersion}}",
              "shaderProfile": "skia-ganesh-3.119.4-v2",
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
                  "name": "{{EscapeJson(displayName)}}",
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
              "packageVersion": 3,
              "packageId": "{{packageId}}",
              "name": "{{EscapeJson(displayName)}}",
              "version": "1.0.0",
              "sdkVersion": "{{EffectPackageProfiles.V2.SdkVersion}}",
              "shaderProfile": "skia-ganesh-3.119.4-v2",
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
                  "name": "{{EscapeJson(displayName)}}",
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

    private static string BuildStarterVerifyJson(string slug, string template, string packageId)
    {
        string mount = template == "material" ? "material" : "instance";
        return $$"""
            {
              "schemaVersion": 1,
              "canvas": { "width": 1280, "height": 720, "fps": 30 },
              "fixture": {
                "preset": "{{DemoScene.Preset}}",
                "layout": "double",
                "background": "{{BackgroundPresetRenderer.Default}}",
                "font": "embedded",
                "audioAnalysis": "none"
              },
              "variants": [
                {
                  "name": "default",
                  "exportId": "{{slug}}",
                  "mount": "{{mount}}",
                  "binding": "project",
                  "preview": { "background": "{{BackgroundPresetRenderer.StarterPreview(packageId)}}" },
                  "overrides": {}
                }
              ]
            }
            """;
    }

    private static string ToKebabSlug(string raw)
    {
        string spaced = Regex.Replace(raw, "([a-z0-9])([A-Z])", "$1-$2");
        string cleaned = Regex.Replace(spaced.ToLowerInvariant(), "[^a-z0-9]+", "-").Trim('-');
        return string.IsNullOrEmpty(cleaned) ? "custom-effect" : cleaned;
    }

    private static string ToPascalIdentifier(string raw)
    {
        string[] parts = Regex.Split(raw, "[^A-Za-z0-9]+")
            .Where(p => p.Length > 0)
            .ToArray();
        if (parts.Length == 0) return "CustomEffect";
        StringBuilder sb = new();
        foreach (string part in parts)
        {
            sb.Append(char.ToUpperInvariant(part[0]));
            if (part.Length > 1) sb.Append(part[1..]);
        }
        string result = sb.ToString();
        if (!char.IsLetter(result[0])) result = "Effect" + result;
        return result;
    }

    private static string EscapeJson(string text)
        => text.Replace("\\", "\\\\").Replace("\"", "\\\"");
}
