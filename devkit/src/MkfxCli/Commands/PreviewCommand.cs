using System.Globalization;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Preview;
using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.MkfxCli.Verification;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.MkfxCli.Commands;

internal static class PreviewCommand
{
    private static readonly HashSet<string> Flags = ["debug-overlay", "transparent", "no-cover", "json", "quiet", "verbose", "help"];
    private static readonly HashSet<string> ValueOptions =
    [
        "layout", "debug-layers", "scenario", "variant", "format", "size", "fps", "start", "duration",
        "cover-time", "background", "backend", "font", "ffmpeg", "output",
    ];

    internal static async Task<int> RunAsync(string[] args, CancellationToken cancellationToken)
    {
        var parsed = ParsedArgs.Parse(args, Flags, ValueOptions,
            new Dictionary<string, string> { ["h"] = "help", ["q"] = "quiet", ["o"] = "output", ["f"] = "format" });
        if (parsed.HasFlag("help"))
        {
            Console.WriteLine($"""
                用法：mkfx preview <效果包目录> [选项]

                渲染连续动画预览与静态封面，供人类验收把控并可直接作为官方市场展示素材。
                  --scenario <verify.json>       显式指定配置（省略时自动探测包旁 verify.json 或自动推导）
                  --variant <名称>                选择要预览的变体（默认取首个变体）
                  --layout <double|single|both>  交错双行（默认）、居中单行，或分目录输出两套
                  --debug-overlay                在所有输出帧上绘制工坊调试层
                  --debug-layers <列表>           只画指定层，逗号分隔 clusters,ruby,cursors,particles,effects
                  -f, --format <webm|mp4|webp|png-seq>  输出格式（默认 webm；webp/png-seq 无需 ffmpeg）
                  --size <WxH>                   画布尺寸（默认 640x360）
                  --fps <帧率>                    帧率（默认 30）
                  --start <时长>                  预览起点（如 1.8s / 1800ms，默认取 verify.json 或 1800ms）
                  --duration <时长>               预览时长（如 4.5s / 4500ms，默认按场景覆盖演唱与退场）
                  --cover-time <时长>             封面截图时刻（默认用场景封面或片段中点）
                  --no-cover                     生成视频时不额外输出 cover.webp
                  --background <预设|图片路径>     背景（见下方列表）
                  --transparent                  透明背景渲染（视频仅 webm 支持 yuva420p，自动做反预乘）
                  --backend <vulkan|cpu>         渲染后端（默认 vulkan，SDK v2 效果要求 Vulkan）
                  --font <旧值>                  仅为兼容保留，统一使用内置 Resource Han Rounded 700
                  --ffmpeg <路径>                 指定 ffmpeg 可执行文件路径
                  -o, --output <目录>             输出目录（默认 ./out/<包名>/preview）
                  --json                         输出结构化 JSON 结果

                内置背景预设（上架时在选定变体的 preview.background 保存背景，preview.coverMs 保存绝对毫秒）
                {BackgroundPresetRenderer.Help}
                """);
            return ExitCodes.Success;
        }

        if (parsed.Positionals.Count != 1)
            throw new CliUsageException("请指定一个效果包目录。用法：mkfx preview <效果包目录> [--format webm]");

        var output = new CliOutput(parsed.HasFlag("json"), parsed.HasFlag("quiet"), parsed.HasFlag("verbose"));
        var resolved = PackagePathResolver.ResolvePackageDirectory(parsed.Positionals[0], parsed.GetOption("scenario"));

        string format = (parsed.GetOption("format") ?? "webm").ToLowerInvariant();
        if (format is not ("webm" or "mp4" or "webp" or "png-seq"))
            throw new CliUsageException($"不支持的预览格式：{format}（支持 webm / mp4 / webp / png-seq）。");

        var (width, height) = ParseSize(parsed.GetOption("size") ?? "640x360");
        int fps = parsed.GetInt("fps") ?? 30;
        if (fps is < 1 or > 120)
            throw new CliUsageException($"fps 超出范围（1~120）：{fps}");

        bool transparent = parsed.HasFlag("transparent");
        bool noCover = parsed.HasFlag("no-cover");
        string backend = (parsed.GetOption("backend") ?? "vulkan").ToLowerInvariant();
        string? ffmpegPath = parsed.GetOption("ffmpeg");

        string outDir = Path.GetFullPath(parsed.GetOption("output")
            ?? Path.Combine(Directory.GetCurrentDirectory(), "out", resolved.DisplayName, "preview"));
        using var overlay = InspectionOverlay.Parse(parsed);
        var layout = DemoScene.ParseLayout(parsed.GetOption("layout"));
        if (overlay != null && parsed.GetOption("output") == null) outDir = Path.Combine(outDir, "debug");
        if (backend is not ("cpu" or "vulkan")) throw new CliUsageException("后端仅支持 vulkan 或 cpu。");
        if (transparent && format == "mp4") throw new CliUsageException("透明视频请使用 webm。");

        var contents = await EffectPackageStorage.ReadSupportedDirectoryAsync(resolved.PackageDir, cancellationToken: cancellationToken).ConfigureAwait(false);
        var definition = EffectPackageDefinition.Read(contents, cancellationToken);
        var config = resolved.ScenarioPath is not null
            ? VerifyConfigLoader.LoadFromFile(resolved.ScenarioPath, definition)
            : VerifyConfigLoader.BuildAutomatic(definition);

        string? variantName = parsed.GetOption("variant");
        var variant = variantName is null
            ? config.Variants[0]
            : config.Variants.FirstOrDefault(v => string.Equals(v.Name, variantName, StringComparison.Ordinal))
              ?? throw new CliUsageException($"找不到变体：{variantName}");

        var scenes = DemoScene.Expand(config.Fixture, variant, layout, contents.LineExitDurationUs);
        string? background = EmbeddedResources.ResolveBackgroundOption(parsed.GetOption("background"), config.BaseDirectory, output);
        var fontSource = DevKitFont.ReportOptions(parsed.GetOption("font"), config.Fixture.Font, output);

        string refsDir = EmbeddedResources.EnsureScriptRefsDirectory();
        string cacheDir = Path.Combine(EmbeddedResources.GetUserCacheRoot(), "script-cache");
        Directory.CreateDirectory(cacheDir);
        var compiler = new ScriptCompiler(refsDir, cacheDir);
        using var videos = new FfmpegVideoFrameProvider();

        List<object> reports = [];
        bool ok = true;
        foreach (var scene in scenes)
        {
            var (success, report) = await RenderSceneAsync(scene, scenes.Length == 1
                ? outDir : Path.Combine(outDir, scene.Layout!)).ConfigureAwait(false);
            ok &= success;
            reports.Add(report);
        }
        if (output.JsonMode)
        {
            if (reports.Count == 1) output.WriteJson(reports[0]);
            else output.WriteJson(new { ok, packageId = contents.PackageId, variant = variant.Name, previews = reports });
        }
        return ok ? ExitCodes.Success : ExitCodes.ValidationFailed;

        async Task<(bool Success, object Report)> RenderSceneAsync(VariantConfig scene, string directory)
        {
            long startMs = parsed.GetDurationMs("start") ?? scene.Preview?.StartMs ?? 1800;
            long durationMs = parsed.GetDurationMs("duration") ?? scene.Preview?.DurationMs ?? 4200;
            if (startMs < 0 || durationMs <= 0)
                throw new CliUsageException("预览起点必须非负且时长必须大于 0。");
            long? preferred = parsed.GetOption("start") == null && parsed.GetOption("duration") == null
                ? scene.Preview?.CoverMs : null;
            long coverMs = parsed.GetDurationMs("cover-time") ?? preferred ?? checked(startMs + durationMs / 2);
            string bgSpec = BackgroundPresetRenderer.Canonical(background ?? scene.Preview?.Background
                ?? scene.BackgroundOverride ?? config.Fixture.Background);
            Directory.CreateDirectory(directory);
            var baseline = FixtureFactory.CreateBaselineProject(config, scene, backgroundOverride: bgSpec,
                widthOverride: width, heightOverride: height, fpsOverride: fps, warn: output.Error);
            var styled = PreviewLyricStyle.Apply(baseline);
            var project = FixtureFactory.ApplyVariant(styled, contents, scene);

            using var spectrum = FixtureFactory.CreateSyntheticSpectrum(project);
            var snapshot = ProjectSnapshot.FromProject(project) with { AudioSpectrum = spectrum };
            var mediaPlan = ProjectMediaDependencyResolver.Resolve(
                snapshot.Effects, snapshot.StyleOverride, snapshot.Lyrics,
                snapshot.LyricPresentation, snapshot.PresetApplications);
            await using var media = mediaPlan.Dependencies.IsEmpty
                ? null
                : await MediaVerifyContext.CreateAsync(snapshot, mediaPlan, transparent, cancellationToken).ConfigureAwait(false);
            if (media is not null)
                snapshot = snapshot with { MediaFeatureInput = media.Input };

            var factory = new ProjectRenderSessionFactory(
                compiler, videos, renderBackend: backend, mediaBinding: media?.Binding,
                graphPixelChecks: false, extraFonts: [DevKitFont.Bytes]);

            await using var session = await factory.CreateAsync(snapshot, cancellationToken).ConfigureAwait(false);

            string? coverPath = null;
            string? videoPath = null;
            string? sequenceDir = null;
            int renderedFrames = 0;
            bool hadRuntimeError = false;


            int count = format == "webp" ? 1 : Math.Max(1, checked((int)Math.Round(durationMs * (double)fps / 1000)));
            int coverIndex = Math.Clamp((int)Math.Round((coverMs - startMs) * (double)fps / 1000), 0, count - 1);
            output.Info($"[预览渲染] {resolved.DisplayName}/{scene.Name}  {scene.Layout}  {bgSpec}  {width}x{height}@{fps}fps  {count} 帧  {format}  {backend}");

            // 封面、序列与编码流共享同一次取帧和叠加。视频只保留当前帧。
            async Task RenderFramesAsync(Stream? stream, CancellationToken ct)
            {
                byte[] straight = stream != null && transparent ? new byte[checked(width * height * 4)] : [];
                for (int i = 0; i < count; i++)
                {
                    ct.ThrowIfCancellationRequested();
                    long timeUs = checked(format == "webp" ? coverMs * 1000L : startMs * 1000L + (long)i * 1_000_000 / fps);
                    var request = RenderRequest.At(snapshot, timeUs) with
                    {
                        Target = new() { PixelWidth = width, PixelHeight = height },
                        Quality = RenderQuality.Final,
                        TransparentBackground = transparent,
                        Inspect = overlay != null,
                    };
                    using var frame = await session.RenderAsync(request, ct).ConfigureAwait(false);
                    hadRuntimeError |= frame.DiagnosticSnapshot.HasError;
                    ReadOnlyMemory<byte> pixels = frame.PixelMemory;
                    bool cover = format == "webp" || (!noCover && i == coverIndex);
                    if (overlay != null || cover || sequenceDir != null)
                    {
                        var copy = pixels.ToArray();
                        overlay?.Draw(copy, width, height, frame.Inspection);
                        pixels = copy;
                        if (cover)
                        {
                            coverPath = Path.Combine(directory, "cover.webp");
                            FixtureFactory.WriteWebp(coverPath, width, height, copy);
                        }
                        if (sequenceDir != null)
                            FixtureFactory.WritePng(Path.Combine(sequenceDir, $"frame-{i + 1:D4}.png"), width, height, copy);
                    }
                    if (stream != null)
                    {
                        if (transparent)
                        {
                            AlphaUnpremultiply.ToStraight(pixels.Span, straight);
                            pixels = straight;
                        }
                        await stream.WriteAsync(pixels, ct).ConfigureAwait(false);
                    }
                    renderedFrames++;
                }
            }

            if (format is "webm" or "mp4")
            {
                videoPath = Path.Combine(directory, $"preview.{format}");
                await FfmpegPreviewExporter.EncodeVideoAsync(ffmpegPath, videoPath, format, width, height, fps,
                    transparent, RenderFramesAsync, cancellationToken).ConfigureAwait(false);
            }
            else
            {
                if (format == "png-seq")
                {
                    sequenceDir = Path.Combine(directory, "frames");
                    Directory.CreateDirectory(sequenceDir);
                }
                await RenderFramesAsync(null, cancellationToken).ConfigureAwait(false);
            }

            long? videoSize = videoPath == null ? null : new FileInfo(videoPath).Length;
            long? coverSize = coverPath == null ? null : new FileInfo(coverPath).Length;
            if (videoPath != null) output.Info($"  视频 -> {videoPath} ({videoSize:N0} bytes)");
            if (coverPath != null) output.Info($"  封面 -> {coverPath} ({coverSize:N0} bytes)");
            if (sequenceDir != null) output.Info($"  帧序列 -> {sequenceDir} ({renderedFrames} 帧)");
            if (hadRuntimeError) output.Error("预览出现运行时错误，请运行 mkfx verify 查看详情。");
            return (!hadRuntimeError, new
            {
                ok = !hadRuntimeError, packageId = contents.PackageId, variant = scene.Name,
                layout = scene.Layout, background = bgSpec, debugLayers = overlay?.Selected,
                font = project.LyricStyle.FontFamilyName, fontSource, fontWeight = project.LyricStyle.FontWeight,
                format, width, height, fps, startMs, durationMs,
                coverTimeMs = coverPath == null ? (long?)null : format == "webp" ? coverMs : startMs + coverIndex * 1000L / fps,
                transparent, renderedFrames, hadRuntimeError, videoPath, videoSizeBytes = videoSize,
                coverPath, coverSizeBytes = coverSize, sequenceDir,
            });
        }
    }

    private static (int Width, int Height) ParseSize(string raw)
    {
        string[] parts = raw.ToLowerInvariant().Split('x');
        if (parts.Length != 2
            || !int.TryParse(parts[0], CultureInfo.InvariantCulture, out int w)
            || !int.TryParse(parts[1], CultureInfo.InvariantCulture, out int h)
            || w <= 0 || h <= 0)
        {
            throw new CliUsageException($"--size 格式无效：{raw}（示例：640x360 或 1280x720）。");
        }
        return (w, h);
    }
}
