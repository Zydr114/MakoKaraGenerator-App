using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.MkfxCli.Verification;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Runtime.Hosting.Authoring;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.MkfxCli.Commands;

internal static class VerifyCommand
{
    private static readonly HashSet<string> Flags =
    [
        "contact-sheet", "no-contact-sheet", "focus-sheet", "no-images", "only-contact-sheet",
        "workshop", "all-exports", "all-material-slots", "allow-zero-diff", "strict",
        "debug-overlay", "json", "quiet", "verbose", "help",
    ];
    private static readonly HashSet<string> ValueOptions = ["layout", "debug-layers", "scenario", "variant", "backend", "background", "font", "material-slot", "output"];

    internal static async Task<int> RunAsync(string[] args, CancellationToken cancellationToken)
    {
        var parsed = ParsedArgs.Parse(args, Flags, ValueOptions,
            new Dictionary<string, string> { ["h"] = "help", ["q"] = "quiet", ["o"] = "output" });
        if (parsed.HasFlag("help"))
        {
            Console.WriteLine($"""
                用法：mkfx verify <效果包目录> [选项]

                对效果包执行全链路准入验证：目录闭包 -> .mkfx 往返 -> Roslyn/资源编译 -> Vulkan 渲染与像素变化核验。
                  --scenario <verify.json>  显式指定验收配置（省略时自动探测包旁 verify.json 或从 manifest 自动推导）
                  --variant <名称,...>       仅运行指定变体（逗号分隔）
                  --layout <double|single|both>  交错双行（默认）、居中单行，或分目录输出两套
                  --debug-overlay           显示工坊调试层，差异仍按原图计算。单帧另存检查 JSON
                  --debug-layers <列表>      只画指定层，逗号分隔 clusters,ruby,cursors,particles,effects
                  --backend <vulkan|cpu>    渲染后端（默认 vulkan，SDK v2 效果要求 Vulkan）
                  --background <预设|路径>  临时覆盖背景（见下方列表）
                  --font <旧值>              仅为兼容保留，统一使用内置 Resource Han Rounded 700
                  --contact-sheet           生成 normal+transparent 关键帧拼图（默认开启）
                  --no-contact-sheet        关闭关键帧拼图
                  --focus-sheet             额外生成深底自动裁切放大特写拼图（*-focus-sheet.png，便于检视辉光/波纹/Ruby 细节）
                  --only-contact-sheet      只保留拼图（含 --focus-sheet），不写单帧 PNG
                  --no-images               不输出任何图片文件
                  --workshop                额外运行官方工坊 {ScriptSampleValidator.TotalFrames} 帧（{ScriptSampleValidator.FramesPerOutput} 普通 + {ScriptSampleValidator.FramesPerOutput} 透明）严苛验证
                  --all-exports             与 --workshop 联用，对包内全部导出执行工坊验证（默认仅验证主导出）
                  --all-material-slots      与 --workshop 联用，逐一验证各材质导出的所有受支持槽位（默认仅首槽位）
                  --material-slot <槽位,...> 与 --workshop 联用，指定各材质导出要逐一验证的槽位（可重复，与上项互斥）
                                            {MaterialSlotSelection.Names}
                                            fill 选两态填充。工坊 stroke 指未唱首层，已唱首层用 sungStroke。
                  --allow-zero-diff         允许与基准逐像素相同（默认零变化判为失败）
                  --strict                  将编译器 Warning 视为失败
                  -o, --output <目录>       验证图片输出目录（默认 ./out/<包名>）
                  --json                    输出结构化 JSON 报告

                场景实例订阅（verify.json 中 variants[].subscription）：
                  project（默认）读取完整工程，branch 读取首个歌词分支，boundSources 仅读取绑定来源。
                  binding 独立控制写入范围，可选 project、branch、lines（首行）或 tokens（首词元）。

                场景材质槽位（verify.json 中 variants[].materialSlots）：
                  材质变体同时挂载所列槽位。为兼容已有场景，stroke 覆盖两态首层，unsungStroke 仅未唱首层。
                  stroke2 至 stroke4 指未唱第 2 至 4 层，sungStroke 至 sungStroke4 指已唱第 1 至 4 层。

                内置测试预设（verify.json 中 fixture.preset）：
                  tori             默认春日向逐字注音，交错双行用第 1、2 行，居中单行用第 3 行
                  ja-standard      旧版 6 行日语（line-0 2000..5000ms 每字 500ms，line-1 5000..8000ms，Reveal=起点 / Hide=终点）
                  ja-ruby          在 ja-standard 基础上附带分段/未分段/单段日语注音（也可在任意变体设 "ruby": true）
                  zh-workshop      6 行简体中文歌词（2000..20000ms，使用资源圆体 SC，支持拼音 Ruby）
                  repeated-chorus  跨 5 行重复词素「光」，用于测试时间线重复计数效果

                内置背景（variants[].background 优先于 fixture.background，验证忽略 preview.background）
                {BackgroundPresetRenderer.Help}
                """);
            return ExitCodes.Success;
        }

        if (parsed.Positionals.Count != 1)
            throw new CliUsageException("请指定一个效果包目录。用法：mkfx verify <效果包目录>");

        var output = new CliOutput(parsed.HasFlag("json"), parsed.HasFlag("quiet"), parsed.HasFlag("verbose"));
        var resolved = PackagePathResolver.ResolvePackageDirectory(parsed.Positionals[0], parsed.GetOption("scenario"));

        string backend = (parsed.GetOption("backend") ?? "vulkan").ToLowerInvariant();
        if (backend is not ("vulkan" or "cpu"))
            throw new CliUsageException($"不支持的渲染后端：{backend}（仅支持 vulkan 或 cpu）。");

        using var overlay = InspectionOverlay.Parse(parsed);
        var layout = DemoScene.ParseLayout(parsed.GetOption("layout"));
        bool noImages = parsed.HasFlag("no-images");
        if (noImages && overlay != null)
            throw new CliUsageException("--no-images 无法输出调试叠加层。");
        bool writeContactSheet = !noImages && !parsed.HasFlag("no-contact-sheet");
        bool writeFocusSheet = !noImages && parsed.HasFlag("focus-sheet");
        bool writeIndividualFrames = !noImages && !parsed.HasFlag("only-contact-sheet");
        bool runWorkshop = parsed.HasFlag("workshop");
        bool allExports = parsed.HasFlag("all-exports");
        bool allMaterialSlots = parsed.HasFlag("all-material-slots");
        var materialSlots = parsed.GetOptions("material-slot");
        if (!runWorkshop && (allExports || allMaterialSlots || materialSlots.Count != 0))
            throw new CliUsageException("--all-exports、--all-material-slots 或 --material-slot 需要与 --workshop 联用。");
        bool allowZeroDiff = parsed.HasFlag("allow-zero-diff");
        bool strict = parsed.HasFlag("strict");

        HashSet<string> variantFilter = parsed.GetOptions("variant")
            .SelectMany(v => v.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            .ToHashSet(StringComparer.Ordinal);

        string outDir = Path.GetFullPath(parsed.GetOption("output")
            ?? Path.Combine(Directory.GetCurrentDirectory(), "out", resolved.DisplayName));

        if (overlay != null && parsed.GetOption("output") == null) outDir = Path.Combine(outDir, "debug");

        string refsDir = EmbeddedResources.EnsureScriptRefsDirectory();
        string cacheDir = Path.Combine(EmbeddedResources.GetUserCacheRoot(), "script-cache");
        Directory.CreateDirectory(cacheDir);

        var compiler = new ScriptCompiler(refsDir, cacheDir);
        using var videos = new FfmpegVideoFrameProvider();

        // 1. 静态校验 + 归档往返 + 编译准入
        output.Info($"[1/3 准入编译] {resolved.DisplayName} ({resolved.PackageDir})");
        var check = await CheckCommand.CheckSingleAsync(resolved, compiler, strict, cancellationToken).ConfigureAwait(false);
        if (!check.Ok)
        {
            if (output.JsonMode)
            {
                output.WriteJson(new { ok = false, stage = "admission", package = check });
            }
            else
            {
                foreach (string err in check.Errors) output.Error("  [Error] " + err);
                foreach (var d in check.Diagnostics)
                    output.Error(d.Format());
            }
            return ExitCodes.ValidationFailed;
        }

        var contents = await EffectPackageStorage.ReadSupportedDirectoryAsync(resolved.PackageDir, cancellationToken: cancellationToken).ConfigureAwait(false);
        var definition = EffectPackageDefinition.Read(contents, cancellationToken);

        var workshopSamples = runWorkshop
            ? MaterialSlotSelection.Workshop(definition, allExports, allMaterialSlots, materialSlots)
            : [];

        // .mkfx 归档往返校验
        string tempArchive = Path.Combine(cacheDir, resolved.DisplayName + "." + Guid.NewGuid().ToString("N") + ".verify.mkfx");
        try
        {
            await EffectPackageTransfer.WriteArchiveAsync(tempArchive, contents, cancellationToken).ConfigureAwait(false);
            var reloaded = await EffectPackageTransfer.ReadSupportedArchiveAsync(tempArchive, cancellationToken: cancellationToken).ConfigureAwait(false);
            if (reloaded.PackageId != contents.PackageId || reloaded.Revision != contents.Revision)
                throw new InvalidOperationException("归档往返后 PackageId 或 Revision 不一致。");
        }
        finally
        {
            if (File.Exists(tempArchive)) File.Delete(tempArchive);
        }

        foreach (var d in check.Diagnostics) output.Info(d.Format());
        output.Info($"   OK  {contents.PackageId}  {contents.Revision[..Math.Min(19, contents.Revision.Length)]}…  导出: {string.Join(", ", check.Exports)}");

        // 2. 加载验证场景配置
        var config = resolved.ScenarioPath is not null
            ? VerifyConfigLoader.LoadFromFile(resolved.ScenarioPath, definition)
            : VerifyConfigLoader.BuildAutomatic(definition);

        var selectedVariants = config.Variants
            .Where(v => variantFilter.Count == 0 || variantFilter.Contains(v.Name))
            .ToArray();
        if (selectedVariants.Length == 0)
            throw new CliUsageException($"没有匹配到任何验证变体（可用：{string.Join(", ", config.Variants.Select(v => v.Name))}）。");

        var fontSource = DevKitFont.ReportOptions(parsed.GetOption("font"), config.Fixture.Font, output);
        string defaultFontFamily = DevKitFont.FamilyFor(config.Fixture.Preset);

        string? backgroundOpt = EmbeddedResources.ResolveBackgroundOption(parsed.GetOption("background"), config.BaseDirectory, output);

        // 3. 逐变体渲染与像素核验
        output.Info($"[2/3 场景渲染] backend={backend}  变体={selectedVariants.Length}  字体={defaultFontFamily}");
        List<object> variantReports = [];
        bool anyFailed = false;

        var scenes = selectedVariants.SelectMany(v =>
            DemoScene.Expand(config.Fixture, v, layout, contents.LineExitDurationUs)).ToArray();
        bool split = scenes.Select(v => v.Layout).Distinct().Count() > 1;
        foreach (var variant in scenes)
        {
            string sceneDir = split ? Path.Combine(outDir, variant.Layout!) : outDir;
            cancellationToken.ThrowIfCancellationRequested();
            string label = $"{resolved.DisplayName}/{variant.Name} · {variant.Layout}";
            if (overlay != null) label += " · DEBUG";
            string background = BackgroundPresetRenderer.Canonical(backgroundOpt ?? variant.BackgroundOverride ?? config.Fixture.Background);
            string preset = variant.PresetOverride ?? config.Fixture.Preset;
            string fontFamily = DevKitFont.FamilyFor(preset);

            output.Info($"== 渲染 {label} ({variant.Mount}:{variant.ExportId})");
            List<string> variantErrors = [];
            List<object> frameSummaries = [];
            List<ContactSheetFrame> normalSheet = [];
            List<ContactSheetFrame> transparentSheet = [];
            long normalDiffTotal = 0;
            long transparentDiffTotal = 0;
            string? contactSheetPath = null;
            string? focusSheetPath = null;

            try
            {
                var baseline = FixtureFactory.CreateBaselineProject(config, variant, backgroundOverride: background, warn: output.Error);
                var project = FixtureFactory.ApplyVariant(baseline, contents, variant);

                foreach (bool transparent in new[] { false, true })
                {
                    string mode = transparent ? "transparent" : "normal";
                    var effectFrames = await FixtureFactory.RenderFramesAsync(
                        compiler, videos, backend, project, variant.TimesUs, transparent, graphPixelChecks: true, cancellationToken, inspect: overlay != null).ConfigureAwait(false);
                    var refFrames = await FixtureFactory.RenderFramesAsync(
                        compiler, videos, backend, baseline, variant.TimesUs, transparent, graphPixelChecks: true, cancellationToken).ConfigureAwait(false);

                    long modeDiff = 0;
                    for (int idx = 0; idx < effectFrames.Count; idx++)
                    {
                        var frame = effectFrames[idx];
                        long diff = FixtureFactory.CountChangedPixels(frame.Pixels, refFrames[idx].Pixels);
                        modeDiff += diff;

                        // 先做无标记画面的像素验证，再对输出副本绘制。基准帧永远不参与绘图。
                        overlay?.Draw(frame.Pixels, frame.Width, frame.Height, frame.Inspection);
                        string? imagePath = null;
                        string? inspectionPath = null;
                        if (writeIndividualFrames)
                        {
                            string fileName = $"{variant.Name}-{mode}-{frame.TimeUs / 1000:D5}ms.png";
                            imagePath = Path.Combine(sceneDir, fileName);
                            FixtureFactory.WritePng(imagePath, frame.Width, frame.Height, frame.Pixels);
                            if (frame.Inspection is { } inspection)
                            {
                                inspectionPath = Path.ChangeExtension(imagePath, ".inspection.json");
                                File.WriteAllBytes(inspectionPath, System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(
                                    new { frame.TimeUs, mode, variant.Layout, inspection }, RenderFrameInspection.JsonOptions));
                            }
                        }

                        if (transparent) transparentSheet.Add(new(frame, diff));
                        else normalSheet.Add(new(frame, diff));

                        string codes = frame.Codes.Count == 0 ? "无" : string.Join(" ", frame.Codes);
                        output.Info($"   {mode,-11} {frame.TimeUs / 1e6,6:F2}s  变化像素 {diff,7}  诊断 {codes}");
                        frameSummaries.Add(new
                        {
                            mode,
                            timeUs = frame.TimeUs,
                            changedPixels = diff,
                            hasError = frame.HasError,
                            diagnostics = frame.Codes,
                            imagePath,
                            inspectionPath,
                            prepared = frame.Inspection?.Prepared,
                        });

                        if (frame.HasError)
                            variantErrors.Add($"{mode} {frame.TimeUs}us 出现 Error 诊断：{codes}");
                    }

                    if (transparent) transparentDiffTotal = modeDiff;
                    else normalDiffTotal = modeDiff;

                    if (modeDiff == 0 && !allowZeroDiff)
                        variantErrors.Add($"{mode} 输出与无效果基准逐像素完全相同，效果未生效。");
                }

                if (writeContactSheet && (normalSheet.Count > 0 || transparentSheet.Count > 0))
                {
                    contactSheetPath = Path.Combine(sceneDir, $"{variant.Name}-contact-sheet.png");
                    string subtitle = $"backend={backend}  {config.Canvas.Width}x{config.Canvas.Height}  normalΔ={normalDiffTotal:N0}px  transparentΔ={transparentDiffTotal:N0}px  font={fontFamily}";
                    ContactSheetRenderer.WriteContactSheet(contactSheetPath, label, subtitle, normalSheet, transparentSheet);
                    output.Info($"   拼图 -> {contactSheetPath}");
                }

                if (writeFocusSheet && transparentSheet.Count > 0)
                {
                    focusSheetPath = Path.Combine(sceneDir, $"{variant.Name}-focus-sheet.png");
                    string subtitle = $"backend={backend}  {config.Canvas.Width}x{config.Canvas.Height}  transparentΔ={transparentDiffTotal:N0}px  font={fontFamily}";
                    ContactSheetRenderer.WriteFocusSheet(focusSheetPath, label, subtitle, transparentSheet);
                    output.Info($"   特写拼图 -> {focusSheetPath}");
                }
            }
            catch (Exception ex)
            {
                variantErrors.Add($"{ex.GetType().Name}: {ex.Message}");
                output.Error($"!! 渲染失败 {label}: {ex.Message}");
            }

            bool variantOk = variantErrors.Count == 0;
            anyFailed |= !variantOk;
            variantReports.Add(new
            {
                name = variant.Name,
                layout = variant.Layout,
                background,
                debugLayers = overlay?.Selected,
                exportId = variant.ExportId,
                mount = variant.Mount,
                font = fontFamily,
                fontWeight = DevKitFont.Weight,
                binding = variant.Binding,
                subscription = variant.MaterialSlots.Count == 0 ? variant.Subscription : null,
                materialSlots = variant.MaterialSlots.Count == 0 ? null : variant.MaterialSlots.Select(MaterialSlotSelection.ScenarioName),
                ok = variantOk,
                normalChangedPixels = normalDiffTotal,
                transparentChangedPixels = transparentDiffTotal,
                contactSheetPath,
                focusSheetPath,
                errors = variantErrors,
                frames = frameSummaries,
            });
        }

        // 4. 可选：官方工坊双输出（normal + transparent）严苛验证
        List<object> workshopReports = [];
        if (runWorkshop)
        {
            output.Info($"[3/3 工坊 {ScriptSampleValidator.TotalFrames} 帧验证] backend={backend}");
            foreach (var (cfg, selectedSlot) in workshopSamples)
            {
                cancellationToken.ThrowIfCancellationRequested();
                string? materialSlot = selectedSlot is { } selected ? TemplateMaterialSlots.Name(selected) : null;
                string label = materialSlot is null ? cfg.ExportId : $"{cfg.ExportId}/{materialSlot}";
                try
                {
                    var slot = selectedSlot ?? TemplateMaterialSlot.UnsungFill;
                    var targets = ScriptSampleBuilder.Targets(cfg, slot, multiLine: true);
                    var sampleTarget = targets.FirstOrDefault(t => t.Key == "project")
                        ?? targets.FirstOrDefault(t => t.Key == "line")
                        ?? targets.First();

                    output.Info($"== 工坊验证 {label} (target={sampleTarget.Key}, {ScriptSampleValidator.TotalFrames} frames)...");
                    var res = await ValidateWorkshopSampleAsync(
                        compiler,
                        videos,
                        backend,
                        new ScriptSampleRequest(cfg, sampleTarget, slot, MultiLine: true),
                        cancellationToken).ConfigureAwait(false);

                    bool wOk = res.Succeeded;
                    anyFailed |= !wOk;
                    workshopReports.Add(new
                    {
                        exportId = cfg.ExportId,
                        materialSlot,
                        target = sampleTarget.Key,
                        font = DevKitFont.Japanese,
                        fontWeight = DevKitFont.Weight,
                        ok = wOk,
                        opaqueFrames = res.OpaqueFrames,
                        transparentFrames = res.TransparentFrames,
                        issues = res.Issues.Select(i => new { i.Transparent, i.TimeUs, i.Code, i.Message, i.IsError }),
                    });

                    output.Info($"   {(wOk ? "OK" : "FAIL")}  opaque={res.OpaqueFrames}  transparent={res.TransparentFrames}  issues={res.Issues.Length}");
                    foreach (var issue in res.Issues.Where(i => i.IsError))
                        output.Error($"   [Error] {(issue.Transparent ? "transparent" : "normal")} {issue.TimeUs / 1e6:F2}s {issue.Code}: {issue.Message}");
                }
                catch (OperationCanceledException) { throw; }
                catch (Exception ex)
                {
                    anyFailed = true;
                    workshopReports.Add(new { exportId = cfg.ExportId, materialSlot, ok = false, error = ex.Message });
                    output.Error($"!! 工坊验证异常 {label}: {ex.Message}");
                }
            }
        }

        if (output.JsonMode)
        {
            output.WriteJson(new
            {
                ok = !anyFailed,
                package = new { contents.PackageId, contents.Name, contents.Version, contents.Revision },
                scenarioSource = resolved.ScenarioPath ?? "auto",
                backend,
                font = defaultFontFamily,
                fontWeight = DevKitFont.Weight,
                fontSource,
                diagnostics = check.Diagnostics,
                variants = variantReports,
                workshop = runWorkshop ? workshopReports : null,
            });
        }
        else
        {
            output.Info(anyFailed ? "验证未通过。" : "全部验证通过！");
        }

        return anyFailed ? ExitCodes.ValidationFailed : ExitCodes.Success;
    }

    private static async Task<RuntimeValidationResult> ValidateWorkshopSampleAsync(
        IScriptCompilationService compiler,
        IVideoFrameProvider videos,
        string backend,
        ScriptSampleRequest request,
        CancellationToken cancellationToken)
    {
        await using var mediaLease = new TemplateSampleLease(Path.Combine(Path.GetTempPath(), "makokara-script-validation"));
        try
        {
            var resources = await mediaLease.LoadAsync(cancellationToken).ConfigureAwait(false);
            var sample = ScriptSampleBuilder.Build(request, resources);
            var baseSnapshot = sample with { StyleOverride = DevKitFont.Apply(sample.StyleOverride, DevKitFont.Japanese) };
            var mediaPlan = ProjectMediaDependencyResolver.Resolve(
                baseSnapshot.Effects,
                baseSnapshot.StyleOverride,
                baseSnapshot.Lyrics,
                baseSnapshot.LyricPresentation,
                baseSnapshot.PresetApplications,
                cancellationToken);

            await using var normalMedia = mediaPlan.Dependencies.IsEmpty
                ? null
                : await MediaVerifyContext.CreateAsync(baseSnapshot, mediaPlan, transparent: false, cancellationToken).ConfigureAwait(false);
            await using var transparentMedia = mediaPlan.Dependencies.IsEmpty
                ? null
                : await MediaVerifyContext.CreateAsync(baseSnapshot, mediaPlan, transparent: true, cancellationToken).ConfigureAwait(false);

            var normalSnapshot = normalMedia is null
                ? baseSnapshot
                : baseSnapshot with { MediaFeatureInput = normalMedia.Input };
            var normalFactory = new ProjectRenderSessionFactory(
                compiler,
                videos,
                renderBackend: backend,
                mediaBinding: normalMedia?.Binding,
                graphPixelChecks: true,
                extraFonts: [DevKitFont.Bytes]);

            RuntimeTransparentOutput? transparentOutput = null;
            if (transparentMedia is not null)
            {
                var transparentSnapshot = baseSnapshot with { MediaFeatureInput = transparentMedia.Input };
                var transparentFactory = new ProjectRenderSessionFactory(
                    compiler,
                    videos,
                    renderBackend: backend,
                    mediaBinding: transparentMedia.Binding,
                    graphPixelChecks: true,
                    extraFonts: [DevKitFont.Bytes]);
                transparentOutput = new RuntimeTransparentOutput(transparentSnapshot, transparentFactory);
            }

            return await new RuntimeFrameValidator(normalFactory, transparentOutput)
                .ValidateAsync(normalSnapshot, new(ScriptSampleValidator.FramesPerOutput), cancellationToken: cancellationToken)
                .ConfigureAwait(false);
        }
        catch (OperationCanceledException) { throw; }
        catch (Exception error)
        {
            string code = error switch
            {
                TemplateSampleException => nameof(ArgumentException),
                PreparedFrameException prepared => prepared.Code,
                EffectPackageException package => package.Code,
                EffectOutputException output => output.Code,
                _ => error.GetType().Name,
            };
            return new(false, 0, 0, [new(false, 0, code, error.Message, true)
                { SampleFailureCode = (error as TemplateSampleException)?.Code }]);
        }
    }
}
