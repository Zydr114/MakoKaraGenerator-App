using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.MkfxCli.Commands;

internal static class CheckCommand
{
    private static readonly HashSet<string> Flags = ["compile", "strict", "json", "quiet", "verbose", "help"];
    private static readonly HashSet<string> ValueOptions = [];

    internal static async Task<int> RunAsync(string[] args, CancellationToken cancellationToken)
    {
        var parsed = ParsedArgs.Parse(args, Flags, ValueOptions, new Dictionary<string, string> { ["h"] = "help", ["q"] = "quiet" });
        if (parsed.HasFlag("help"))
        {
            Console.WriteLine("""
                用法：mkfx check <效果包目录> [...] [--compile] [--strict] [--json]

                校验效果包目录闭包、manifest 合同、文件 SHA-256 与语义规则。
                  --compile  同时运行 Roslyn C# 14 + 纯度分析器（MKV2001-2009）与全套图片/Shader/图/材质/SVG 准入校验
                  --strict   将编译及最低 API 声明警告视为失败
                """);
            return ExitCodes.Success;
        }

        if (parsed.Positionals.Count == 0)
            throw new CliUsageException("请至少指定一个效果包目录。用法：mkfx check <效果包目录> [--compile]");

        bool runCompile = parsed.HasFlag("compile");
        bool strict = parsed.HasFlag("strict");
        var output = new CliOutput(parsed.HasFlag("json"), parsed.HasFlag("quiet"), parsed.HasFlag("verbose"));

        ScriptCompiler? compiler = null;
        if (runCompile)
        {
            string refsDir = EmbeddedResources.EnsureScriptRefsDirectory();
            string cacheDir = Path.Combine(EmbeddedResources.GetUserCacheRoot(), "script-cache");
            Directory.CreateDirectory(cacheDir);
            compiler = new ScriptCompiler(refsDir, cacheDir);
        }

        List<object> reports = [];
        bool anyFailed = false;

        foreach (string arg in parsed.Positionals)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var resolved = PackagePathResolver.ResolvePackageDirectory(arg);
            var item = await CheckSingleAsync(resolved, compiler, strict, cancellationToken).ConfigureAwait(false);
            anyFailed |= !item.Ok;
            reports.Add(item);

            if (!output.JsonMode)
            {
                if (item.Ok)
                {
                    output.Info($"{resolved.DisplayName}: 通过  {item.PackageId}  {item.Revision?[..Math.Min(19, item.Revision.Length)]}  导出=[{string.Join(", ", item.Exports)}]");
                }
                else
                {
                    output.Error($"{resolved.DisplayName}: 失败");
                }

                foreach (string err in item.Errors)
                    output.Error("  [Error] " + err);
                foreach (var diag in item.Diagnostics)
                {
                    if (diag.Severity == "Error" || strict)
                        output.Error(diag.Format());
                    else
                        output.Info(diag.Format());
                }
            }
        }

        if (output.JsonMode)
            output.WriteJson(new { ok = !anyFailed, compiled = runCompile, strict, packages = reports });

        return anyFailed ? ExitCodes.ValidationFailed : ExitCodes.Success;
    }

    internal static async Task<PackageCheckResult> CheckSingleAsync(
        ResolvedTarget resolved,
        ScriptCompiler? compiler,
        bool strict,
        CancellationToken cancellationToken)
    {
        List<string> errors = [];
        List<DiagnosticItem> diagnostics = [];
        List<string> exports = [];
        string? packageId = null;
        string? revision = null;

        var precheck = ManifestHelper.Refresh(resolved.PackageDir, writeChanges: false);
        errors.AddRange(precheck.Problems);
        foreach (string stale in precheck.UpdatedFiles)
            errors.Add($"SHA-256 过期：{stale}（请先运行 mkfx refresh）");

        if (errors.Count == 0)
        {
            try
            {
                var contents = await EffectPackageStorage.ReadSupportedDirectoryAsync(resolved.PackageDir, cancellationToken: cancellationToken).ConfigureAwait(false);
                var definition = EffectPackageDefinition.Read(contents, cancellationToken);
                packageId = contents.PackageId;
                revision = contents.Revision;
                exports.AddRange(definition.Exports.Select(e => e switch
                {
                    EffectControllerDefinition => $"{e.Id}(controller)",
                    EffectMaterialDefinition => $"{e.Id}(material)",
                    EffectGraphDefinition => $"{e.Id}(graph)",
                    _ => e.Id,
                }));

                ValidateControllerCapabilityOutputCoverage(definition, errors);

                if (compiler is not null)
                {
                    var compiled = await CompiledEffectPackage.CompileAsync(
                        definition,
                        compiler,
                        new PackageImageValidator(),
                        new PackageShaderValidator(),
                        new PackageImageGraphValidator(),
                        new PackageMaterialValidator(),
                        new PackageSvgValidator(),
                        cancellationToken).ConfigureAwait(false);

                    if (compiled.ControllerArtifact is { } artifact)
                    {
                        var reports = artifact.Diagnostics;
                        if (artifact.Succeeded && !contents.Requires.Contains(CapabilityNames.Api210R1)
                            && SdkApiRevision.FindMissingRequirement(EffectPackageSources.Read(contents), cancellationToken) is { } missing)
                            reports = reports.Add(missing);
                        foreach (var d in reports)
                        {
                            diagnostics.Add(new DiagnosticItem(
                                d.IsError ? "Error" : "Warning",
                                d.Code,
                                d.Path,
                                d.Line,
                                d.Column,
                                d.Message));
                        }
                    }

                    if (!compiled.Succeeded)
                        errors.Add("效果包准入校验或 C# 编译失败。");
                    else if (strict && diagnostics.Any(d => d.Severity == "Warning"))
                        errors.Add("严格模式下存在编译或最低 API 声明警告。");
                }
            }
            catch (EffectPackageException ex)
            {
                errors.Add($"{ex.Code} ({ex.Path}): {ex.Message}");
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                errors.Add($"{ex.GetType().Name}: {ex.Message}");
            }
        }

        return new PackageCheckResult(
            resolved.DisplayName,
            resolved.PackageDir,
            errors.Count == 0,
            packageId,
            revision,
            exports,
            errors,
            diagnostics);
    }

    private static void ValidateControllerCapabilityOutputCoverage(EffectPackageDefinition definition, List<string> errors)
    {
        if (definition.Controllers.Length == 0)
            return;

        // 遵循引擎为每个控制器解析出的有效分支，仅校验实际启用的可选能力与回退输出。
        foreach (var controller in definition.Controllers)
        {
            foreach (string target in new[] { "line", "cluster" })
            {
                string capability = target + ".opacity";
                // 旧 2.10 的透明度只要求输出目标。后续字簇写入还要求在该输出上明示能力。
                var writes = controller.Outputs.Where(o => o.Kind == "StyleModulation" && o.Target == target).ToArray();
                if (!controller.Capabilities.Contains(capability)
                    && writes.Any(o => target != "cluster" || !o.Requires.Any(r => r is "cluster.font" or "cluster.glyph" or "cluster.style")))
                    errors.Add($"控制器 {controller.Id} 的 StyleModulation/{target} 输出缺少能力 '{capability}'。");
                if (writes.Length == 0 && !definition.Requires.Contains(capability)
                    && controller.Outputs.Any(o => o.Requires.Contains(capability)))
                    errors.Add($"控制器 {controller.Id} 启用了可选能力 '{capability}'，但缺少 StyleModulation/{target} 输出。");
            }
        }

        // 汇总所有控制器导出声明的 (Kind, Target) 组合，避免等到工坊渲染才触发 UndeclaredPackageOutput
        var outputs = definition.Controllers.SelectMany(c => c.Outputs).ToArray();
        var declaredOutputs = outputs
            .Select(o => (o.Kind, o.Target))
            .ToHashSet();

        foreach (string cap in definition.Contents.Requires)
        {
            if (cap is "token.typography" or "cluster.font" or "cluster.glyph" or "cluster.style")
            {
                string target = cap == "token.typography" ? "baseToken" : "cluster";
                if (!outputs.Any(o =>
                    o.Kind == "StyleModulation" && o.Target == target && o.Requires.Contains(cap)))
                    errors.Add($"清单 requires 声明了 '{cap}'，控制器还须在 StyleModulation/{target} 输出的 requires 中明确声明 '{cap}'。");
                continue;
            }
            if (cap == "cluster.glyphLayers" && !outputs.Any(o =>
                o.Kind == "StyleModulation" && o.Target == "cluster"
                    && o.Requires.Contains("cluster.glyph") && o.Requires.Contains("cluster.glyphLayers")))
                errors.Add("分层字面需要在同一个 StyleModulation/cluster 输出中同时声明 cluster.glyph 和 cluster.glyphLayers。");
            if (cap is "sweep.mask" or "visuals.attachment")
            {
                if (cap == "sweep.mask" && !definition.Contents.Requires.Contains("sweep.ink"))
                    errors.Add("sweep.mask 须同时在包级 requires 声明 sweep.ink，以取得本帧扫字场。");
                if (!outputs.Any(o => o.Kind == "Overlay" && o.Target == "canvas" && o.Requires.Contains(cap)
                    && (o.Requires.Any(r => r is "visuals.sprites" or "visuals.dynamicPath" or "visuals.mesh2d")
                        || o.Requires.Contains("visuals.paths") && o.Requires.Contains("resources.svg.vector"))))
                    errors.Add($"清单 requires 声明了 '{cap}'，须在同一个 Overlay/canvas 输出中明确声明 '{cap}' 和支持的图元能力（图片、SVG 矢量、动态路径或网格）。");
                continue;
            }
            if (cap == "visuals.replacement" && !definition.Contents.Requires.Contains("visuals.textSurface"))
                errors.Add("visuals.replacement 必须同时声明 visuals.textSurface。");
            if (cap == "graph.params.dynamic" && !declaredOutputs.Any(o =>
                o.Kind == "ImageGraph" && o.Target is "tokenFamily" or "line" or "textMark" or "group"
                || o.Kind == "StyleModulation" && o.Target is "tokenFamily" or "baseToken" or "textMark")
                && !outputs.Any(o => o.Kind == "StyleModulation" && o.Target == "cluster" && o.Requires.Contains("cluster.style")))
                errors.Add("graph.params.dynamic 需要 ImageGraph 图输出或 StyleModulation 材质输出。");
            (string kind, string[] targets)? expected = cap switch
            {
                "transform.25d" => ("VisualTransform", ["tokenFamily", "baseToken", "line", "group", "cluster", "textMark"]),
                "visuals.replacement" => ("VisualTransform", ["tokenFamily", "baseToken", "line", "cluster"]),
                "visuals.textSurface" when definition.Contents.Requires.Contains("visuals.replacement") => null,
                "visuals.textSurface" or "visuals.afterimages" => ("Overlay", ["canvas"]),
                "geometry.deformer" => ("VisualTransform", ["tokenFamily", "baseToken", "cluster", "textMark"]),
                "particles.sources.v2" or "particles.attachment" or "visuals.dynamicPath" or "visuals.mesh2d" or "visuals.ribbon" or "visuals.polyline" or "visuals.instances" or "visuals.layers.extended"
                    => ("Overlay", ["canvas"]),
                "material.layer.transient" => ("StyleModulation", ["tokenFamily", "baseToken", "textMark"]),
                "cluster.affine" or "cluster.warp" => ("VisualTransform", ["cluster"]),
                "line.affine" => ("VisualTransform", ["line"]),
                "group.affine" => ("VisualTransform", ["group"]),
                "cluster.opacity" => ("StyleModulation", ["cluster"]),
                "line.opacity" => ("StyleModulation", ["line"]),
                "group.opacity" => ("StyleModulation", ["group"]),
                "mark.affine" or "mark.warp" => ("VisualTransform", ["textMark"]),
                "token.affine" or "token.warp" => ("VisualTransform", ["tokenFamily", "baseToken"]),
                "token.opacity" or "style.fill" or "style.stroke" or "style.shadow" or "style.glow" or "style.wipe" or "material.uniform"
                    or "style.glow.transient" or "style.shadow.transient"
                    => ("StyleModulation", ["tokenFamily", "baseToken", "textMark"]),
                "image.graph.group" => ("ImageGraph", ["group"]),
                "image.graph.weight" => ("ImageGraph", ["tokenFamily", "line", "textMark", "group"]),
                // 时间线是只读输入，不能据此要求控制器再声明一个写入目标。
                "timeline.index" or "timeline.events.v2" => null,
                _ => null,
            };

            if (expected is not { } rule)
                continue;

            bool covered = rule.targets.Any(t => declaredOutputs.Contains((rule.kind, t)));
            if (!covered)
            {
                string targetsDesc = string.Join(" / ", rule.targets.Select(t => $"{rule.kind}/{t}"));
                errors.Add($"清单 requires 声明了 '{cap}'，但控制器导出的 outputs 中缺少对应的 {targetsDesc} 声明（运行期会触发 UndeclaredPackageOutput）。");
            }
        }
    }

    internal sealed record DiagnosticItem(string Severity, string Code, string? Path, int Line, int Column, string Message)
    {
        internal string Format()
        {
            string location = string.IsNullOrEmpty(Path) ? "" : $" {Path}:{Line}:{Column}";
            return $"  [{Severity}] {Code}{location} {Message}";
        }
    }
    internal sealed record PackageCheckResult(
        string Name,
        string PackageDir,
        bool Ok,
        string? PackageId,
        string? Revision,
        IReadOnlyList<string> Exports,
        IReadOnlyList<string> Errors,
        IReadOnlyList<DiagnosticItem> Diagnostics);
}
