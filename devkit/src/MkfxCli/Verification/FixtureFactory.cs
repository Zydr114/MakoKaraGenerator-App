using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Runtime.Hosting.Authoring;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;
using SkiaSharp;

namespace MakoKaraGenerator.MkfxCli.Verification;

internal sealed record RenderedFrameData(
    long TimeUs,
    int Width,
    int Height,
    byte[] Pixels,
    bool HasError,
    IReadOnlyList<string> Codes,
    RenderFrameInspection? Inspection = null);

internal static class FixtureFactory
{
    private static readonly string[] JaTexts =
        ["朝の光浴びて", "青い空見上げ", "風の声を聞く", "君と歩く道に", "夢の花が咲く", "明日へ続いて"];

    private static readonly string[] ZhTexts =
        ["晨光照亮天际", "微风拂过耳畔", "星辰闪耀夜空", "与你同行远方", "梦想之花盛放", "奔向明日彼岸"];

    internal static Project CreateBaselineProject(
        VerifyConfig config,
        VariantConfig variant,
        string? backgroundOverride = null,
        int? widthOverride = null,
        int? heightOverride = null,
        int? fpsOverride = null,
        Action<string>? warn = null)
    {
        int width = widthOverride ?? config.Canvas.Width;
        int height = heightOverride ?? config.Canvas.Height;
        int fps = fpsOverride ?? config.Canvas.Fps;
        string preset = variant.PresetOverride ?? config.Fixture.Preset;
        string family = DevKitFont.FamilyFor(preset);
        string bgSpec = backgroundOverride ?? variant.BackgroundOverride ?? config.Fixture.Background;

        LyricLine[] lines;
        long totalDurationUs;

        var effectiveCustomLines = DemoScene.CustomLines(config.Fixture, variant);
        bool demo = DemoScene.IsDemo(config.Fixture, variant);
        string layout = variant.Layout ?? config.Fixture.Layout ?? (demo ? "double" : "auto");

        if (demo)
        {
            lines = DemoScene.Lines(layout, variant.Ruby ?? true);
            totalDurationUs = Math.Max(10_000_000L, lines[^1].Time!.Value.EndUs + 3_000_000L);
        }
        else if (effectiveCustomLines is { Count: > 0 } custom)
        {
            using var face = DevKitFont.OpenFace(family);
            HashSet<string> missing = [];
            lines = [.. custom.Select((line, row) => CreateUniformLine($"line-{row}", line.Text,
                line.StartMs * 1000L, line.EndMs * 1000L, $"r{row}t", face, missing))];
            if (missing.Count > 0)
                warn?.Invoke($"警告：资源圆体缺少以下字符，已用 □ 代替：{string.Join("、", missing)}。");
            totalDurationUs = Math.Max(10_000_000L, custom.Max(l => l.EndMs) * 1000L + 3_000_000L);
        }
        else if (string.Equals(preset, "zh-workshop", StringComparison.OrdinalIgnoreCase))
        {
            lines = [.. ZhTexts.Select((text, row) =>
            {
                long start = 2_000_000L + row * 3_000_000L;
                long end = row == ZhTexts.Length - 1 ? 20_000_000L : start + 3_000_000L;
                return CreateUniformLine($"line-{row}", text, start, end, $"r{row}t");
            })];
            totalDurationUs = 20_000_000L;
        }
        else
        {
            lines = [.. JaTexts.Select((text, row) =>
            {
                long start = 2_000_000L + row * 3_000_000L;
                long end = row == JaTexts.Length - 1 ? 20_000_000L : start + 3_000_000L;
                return CreateUniformLine($"line-{row}", text, start, end, $"r{row}t");
            })];
            totalDurationUs = 20_000_000L;
        }

        BackgroundSource bgSource = ResolveBackground(bgSpec, config.BaseDirectory, width, height);
        int fontSizePx = width == config.Canvas.Width
            ? config.Fixture.FontSizePx
            : Math.Max(28, (int)Math.Round(config.Fixture.FontSizePx * (width / (double)config.Canvas.Width)));
        float strokeWidth = Math.Max(2f, (float)(4.0 * width / 1280.0));

        // 基准图与挂载图共用相同的描边层数、宽度，防止仅因轮廓变粗就通过像素差异检查。
        StrokeLayers BaselineStrokes(bool sung)
        {
            var indices = variant.MaterialSlots.Where(slot => TemplateMaterialSlots.IsStroke(slot)
                    && TemplateMaterialSlots.IsSung(slot) == sung)
                .Select(TemplateMaterialSlots.StrokeIndex).ToHashSet();
            int count = indices.Count == 0 ? 1 : indices.Max() + 1;
            return StrokeLayers.From(Enumerable.Range(0, count).Select(i => new StrokeSpec
            {
                Color = new(26, 28, 38, 255),
                WidthPx = indices.Contains(i) ? Math.Max(4f, strokeWidth * 1.5f) : strokeWidth,
            }));
        }

        var frameRate = fps switch
        {
            24 => FrameRate.Fps24,
            30 => FrameRate.Fps30,
            60 => FrameRate.Fps60,
            _ => new FrameRate(fps, 1),
        };

        var style = WithStrokes(LyricStyle.Default with
        {
            FontSizePx = fontSizePx,
            UnsungFill = new() { Color = new(242, 244, 248, 255) },
            SungFill = new() { Color = new(255, 120, 170, 255) },
        }, BaselineStrokes(false), BaselineStrokes(true));
        var project = Project.Create(
            "MKFX DevKit verification",
            Composition.Create(width, height, frameRate, backgroundColor: new(20, 26, 44), outputDurationUs: totalDurationUs)
                with { MotionBlur = config.Canvas.MotionBlur },
            LyricsDocument.Create(lines),
            styleOverride: DevKitFont.Apply(LyricStyleOverride.FromStyle(style), family),
            background: bgSource);

        if (!demo && (variant.Ruby == true || string.Equals(preset, "ja-ruby", StringComparison.OrdinalIgnoreCase)))
        {
            project = string.Equals(preset, "zh-workshop", StringComparison.OrdinalIgnoreCase)
                ? WithSampleChineseRuby(project)
                : WithSampleJapaneseRuby(project);
        }

        if (string.Equals(preset, "repeated-chorus", StringComparison.OrdinalIgnoreCase))
        {
            project = WithRepeatedChorus(project);
        }

        if (variant.WithAudioAnalysis)
        {
            project = project with
            {
                AudioPath = "synthetic-audio.wav",
                AudioAnalysis = CreateSyntheticAudioAnalysis(totalDurationUs),
            };
        }

        return DemoScene.Arrange(project, layout);
    }

    private static LyricStyle WithStrokes(LyricStyle style, StrokeLayers unsung, StrokeLayers sung) => style with
    {
        Unsung = style.Unsung with { Strokes = unsung },
        Sung = style.Sung with { Strokes = sung == unsung ? Followable.Follow<StrokeLayers>() : Followable.Set(sung) },
    };

    internal static Project ApplyVariant(Project baseline, EffectPackageContents package, VariantConfig variant)
    {
        if (string.Equals(variant.Mount, "material", StringComparison.OrdinalIgnoreCase))
        {
            var material = new MaterialSpec.PackageMaterial(
                package.PackageId,
                package.Revision,
                variant.ExportId,
                EffectParameterOverrides.Parse(variant.OverridesJson));
            var style = baseline.LyricStyle;
            var slots = variant.MaterialSlots;
            if (slots.Contains(TemplateMaterialSlot.UnsungFill)) style = style with { UnsungFill = new() { Material = material } };
            if (slots.Contains(TemplateMaterialSlot.SungFill)) style = style with { SungFill = new() { Material = material } };

            StrokeLayers ReplaceStrokes(bool sung) => StrokeLayers.From(style.Appearance(sung).Strokes.Select((layer, index) =>
                slots.Contains(TemplateMaterialSlots.ForStroke(sung, index)) ? layer with { Material = material } : layer));
            if (slots.Any(TemplateMaterialSlots.IsStroke))
                style = WithStrokes(style, ReplaceStrokes(false), ReplaceStrokes(true));
            return baseline with { StyleOverride = LyricStyleOverride.FromStyle(style), Effects = new([package]) };
        }

        var binding = ResolveBinding(baseline, variant.Binding);
        return baseline with
        {
            Effects = new([package], [new ProjectEffectInstance
            {
                Id = "mkfx-verify-" + variant.ExportId,
                Name = variant.ExportId,
                PackageId = package.PackageId,
                Revision = package.Revision,
                ExportId = variant.ExportId,
                Binding = binding,
                Subscription = new(variant.Subscription, variant.Subscription == "branch" ? baseline.Lyrics.Branches[0].Id : null),
                Seed = variant.Seed,
                Parameters = EffectParameterOverrides.Parse(variant.OverridesJson),
            }]),
        };
    }

    internal static async Task<List<RenderedFrameData>> RenderFramesAsync(
        IScriptCompilationService compiler,
        IVideoFrameProvider videos,
        string backend,
        Project project,
        IReadOnlyList<long> timesUs,
        bool transparent,
        bool graphPixelChecks = true,
        CancellationToken cancellationToken = default,
        bool inspect = false)
    {
        using var spectrum = CreateSyntheticSpectrum(project);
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
            compiler,
            videos,
            renderBackend: backend,
            mediaBinding: media?.Binding,
            graphPixelChecks: graphPixelChecks,
            extraFonts: [DevKitFont.Bytes]);

        int width = snapshot.Composition.CanvasWidth;
        int height = snapshot.Composition.CanvasHeight;

        await using var session = await factory.CreateAsync(snapshot, cancellationToken).ConfigureAwait(false);
        List<RenderedFrameData> results = new(timesUs.Count);
        foreach (long timeUs in timesUs)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var request = RenderRequest.At(snapshot, timeUs) with
            {
                Target = new() { PixelWidth = width, PixelHeight = height },
                Quality = RenderQuality.Final,
                TransparentBackground = transparent,
                Inspect = inspect,
            };
            using RenderFrame frame = await session.RenderAsync(request, cancellationToken).ConfigureAwait(false);
            if (frame.Format != PixelFormat.Bgra8888Premultiplied || frame.Stride != width * 4)
                throw new InvalidOperationException("渲染帧格式或步长不符合 BGRA8888 预乘约定。");

            List<string> codes = [];
            codes.AddRange(frame.DiagnosticSnapshot.ReadAll().Select(item =>
                $"{item.Diagnostic.Diagnostic.Severity}:{item.Diagnostic.Diagnostic.Code}({item.Diagnostic.Diagnostic.Message})"));
            codes.AddRange(frame.ImageEffectDiagnostics.Select(item => "image:" + item.Code));
            codes.AddRange(frame.MaterialDiagnostics.Select(item => "material:" + item.Code));
            results.Add(new(timeUs, width, height, frame.PixelMemory.ToArray(), frame.DiagnosticSnapshot.HasError,
                [.. codes.Distinct(StringComparer.Ordinal)], frame.Inspection));
        }
        return results;
    }

    internal static long CountChangedPixels(byte[] left, byte[] right)
    {
        long count = 0;
        int len = Math.Min(left.Length, right.Length);
        for (int offset = 0; offset + 3 < len; offset += 4)
        {
            if (BitConverter.ToUInt32(left, offset) != BitConverter.ToUInt32(right, offset))
                count++;
        }
        return count;
    }

    internal static void WritePng(string path, int width, int height, byte[] pixels)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        using var bitmap = ToBitmap(width, height, pixels);
        using var image = SKImage.FromBitmap(bitmap);
        using var png = image.Encode(SKEncodedImageFormat.Png, 100);
        File.WriteAllBytes(path, png.ToArray());
    }

    internal static void WriteWebp(string path, int width, int height, byte[] pixels, int quality = 85)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        using var bitmap = ToBitmap(width, height, pixels);
        using var image = SKImage.FromBitmap(bitmap);
        using var webp = image.Encode(SKEncodedImageFormat.Webp, quality);
        File.WriteAllBytes(path, webp.ToArray());
    }

    internal static SKBitmap ToBitmap(int width, int height, byte[] pixels)
    {
        var bitmap = new SKBitmap(new SKImageInfo(width, height, SKColorType.Bgra8888, SKAlphaType.Premul));
        System.Runtime.InteropServices.Marshal.Copy(pixels, 0, bitmap.GetPixels(), pixels.Length);
        return bitmap;
    }

    // 合成基准与旧标量共享 120 BPM、20 ms 网格，预览和验证消费同一种只读轨。
    // 固定三个频点与带符号 PCM 统计用于检验采样、相位和时间跳转，无外部文件依赖。
    internal static AudioSpectrumTrack? CreateSyntheticSpectrum(Project project)
    {
        if (project.AudioPath != "synthetic-audio.wav" || project.AudioAnalysis?.Data is not { } data
            || !project.Effects.Packages.Any(package => package.Requires.Any(IsAudio)
                || package.OptionalRequires.Any(optional => IsAudio(optional.Capability)))) return null;
        var stream = new MemoryStream();
        try
        {
            using var writer = new AudioSpectrumTrackWriter(stream, data.SourceHash);
            var row = new float[AudioSpectrumTrack.RowValues];
            for (int hop = 0; hop < data.Points.Length; hop++)
            {
                float pulse = (float)data.Points[hop].Pulse;
                row[4] = (float)data.Points[hop].BassLevel;
                row[32] = pulse * .2f;
                row[128] = pulse * pulse * .15f;
                row[^2] = row[4] + row[32] + row[128];
                row[^3] = MathF.Sqrt((row[4] * row[4] + row[32] * row[32] + row[128] * row[128]) / 2);
                row[^1] = row[4] * MathF.Cos((float)(Math.Tau * (hop % 8) * 15 / 8));
                writer.Append(row);
            }
            return AudioSpectrumTrack.Open(stream, data.SourceHash, writer.Complete(data.PcmHash, data.SampleCount));
        }
        catch { stream.Dispose(); throw; }

        static bool IsAudio(string capability) => capability is "audio.spectrum" or "audio.rhythm" or "audio.gpuTexture";
    }

    internal static ProjectAudioAnalysis CreateSyntheticAudioAnalysis(long durationUs)
    {
        long sampleCount = durationUs * AudioAnalysisProfile.SampleRate / 1_000_000L;
        long hopCount = sampleCount / AudioAnalysisProfile.HopSamples +
                        (sampleCount % AudioAnalysisProfile.HopSamples == 0 ? 0 : 1);
        var points = new List<AudioAnalysisPoint>((int)hopCount);
        for (long i = 0; i < hopCount; i++)
        {
            long timeUs = i * AudioAnalysisProfile.HopUs;
            double beats = (timeUs / 1_000_000d) * 2.0; // 120 BPM
            double phase = beats - Math.Floor(beats);
            double impulse = Math.Pow(1.0 - phase, 2.2);
            double bass = Math.Clamp(0.25 + 0.70 * impulse, 0.0, 1.0);
            double pulse = Math.Clamp(0.20 + 0.75 * impulse, 0.0, 1.0);
            points.Add(new AudioAnalysisPoint(timeUs, bass, pulse, phase, 0.92));
        }

        string sourceHash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("mkfx-verify-audio-source")));
        string pcmHash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("mkfx-verify-audio-pcm")));
        return ProjectAudioAnalysis.Available(new AudioAnalysisRevision(sourceHash, pcmHash, sampleCount, points));
    }

    private static LyricLine CreateUniformLine(string id, string text, long startUs, long endUs, string tokenPrefix,
        SKTypeface? face = null, HashSet<string>? missing = null)
    {
        // 按文本元素均分行时长，代理对、组合音标和 ZWJ 序列不能拆成多个占位符。
        List<string> elements = [];
        var enumerator = StringInfo.GetTextElementEnumerator(text);
        while (enumerator.MoveNext())
        {
            string element = enumerator.GetTextElement();
            if (face != null && !SkiaTypefaceCoverage.IsElementCoveredBy(face, element))
            {
                string codes = string.Join(" ", element.EnumerateRunes().Select(r => $"U+{r.Value:X4}"));
                missing?.Add($"{element} ({codes})");
                element = "□";
            }
            elements.Add(element);
        }
        int count = Math.Max(1, elements.Count);
        long step = (endUs - startUs) / count;
        var tokens = elements.Select((element, index) => LyricToken.Create(
            tokenPrefix + index,
            element,
            new(startUs + index * step, index == count - 1 ? endUs : startUs + (index + 1) * step),
            TimingStatus.Edited)).ToArray();
        return LyricLine.Create(id, string.Concat(elements), new(startUs, endUs), TimingStatus.Edited, tokens);
    }

    private static BackgroundSource ResolveBackground(string bgSpec, string? baseDir, int width, int height)
    {
        if (string.Equals(bgSpec, "solid", StringComparison.OrdinalIgnoreCase)
            || string.Equals(bgSpec, "none", StringComparison.OrdinalIgnoreCase))
        {
            return BackgroundSource.Color;
        }
        if (EmbeddedResources.TryEnsurePresetBackgroundPath(bgSpec, width, height, out string presetPath))
        {
            return BackgroundSource.ForImage(presetPath, BackgroundFit.Cover);
        }

        string candidate = Path.IsPathRooted(bgSpec) || string.IsNullOrWhiteSpace(baseDir)
            ? Path.GetFullPath(bgSpec)
            : Path.GetFullPath(Path.Combine(baseDir, bgSpec));
        if (!File.Exists(candidate))
            throw new FileNotFoundException($"找不到验证背景图片：{candidate}", candidate);
        return BackgroundSource.ForImage(candidate, BackgroundFit.Cover);
    }

    private static ProjectEffectBinding ResolveBinding(Project project, string binding)
    {
        var branch = project.Lyrics.Branches[0];
        var firstLine = branch.Lines[0];
        return binding.ToLowerInvariant() switch
        {
            "project" => new(ProjectEffectBindingKind.Project),
            "branch" => new(ProjectEffectBindingKind.Branch, branch.Id),
            "lines" or "line" => new(ProjectEffectBindingKind.Lines, ids: [firstLine.Id]),
            "tokens" or "token" => new(ProjectEffectBindingKind.Tokens, ids: [firstLine.Tokens[0].Id]),
            _ => throw new CliUsageException($"不支持的 binding：{binding}。"),
        };
    }

    private static Project WithSampleJapaneseRuby(Project project)
    {
        var branch = project.Lyrics.Branches[0];
        var line0 = branch.Lines[0];
        if (line0.Tokens.Length < 4) return project;
        long t0Start = line0.Tokens[0].Time!.Value.StartUs;
        long t0Mid = (t0Start + line0.Tokens[0].Time!.Value.EndUs) / 2;
        long t0End = line0.Tokens[0].Time!.Value.EndUs;
        long t3Start = line0.Tokens[3].Time!.Value.StartUs;
        long t3End = line0.Tokens[3].Time!.Value.EndUs;

        var ruby0 = new RubyAnnotation
        {
            Id = "ruby-r0t0",
            BaseTokenId = line0.Tokens[0].Id,
            Text = "あさ",
            Segments =
            [
                RubyTextSegment.Create("ruby-r0t0-seg-1", "あ", new MakoKaraGenerator.Core.Time.TimeRange(t0Start, t0Mid), TimingStatus.Edited),
                RubyTextSegment.Create("ruby-r0t0-seg-2", "さ", new MakoKaraGenerator.Core.Time.TimeRange(t0Mid, t0End), TimingStatus.Edited),
            ],
            Language = "ja",
            RelativeScale = 0.5,
            GapPx = 2,
            Alignment = RubyAlignment.Center,
        };
        var ruby2 = RubyAnnotation.Create("ruby-r0t2", line0.Tokens[2].Id, "ひかり", language: "ja");
        var ruby3 = new RubyAnnotation
        {
            Id = "ruby-r0t3",
            BaseTokenId = line0.Tokens[3].Id,
            Text = "あ",
            Segments = [RubyTextSegment.Create("ruby-r0t3-seg-1", "あ", new MakoKaraGenerator.Core.Time.TimeRange(t3Start, t3End), TimingStatus.Edited)],
            Language = "ja",
            RelativeScale = 0.5,
            GapPx = 2,
            Alignment = RubyAlignment.Center,
        };

        var updatedLine0 = line0 with { RubyAnnotations = [ruby0, ruby2, ruby3] };
        var updatedBranch = branch with { Lines = branch.Lines.SetItem(0, updatedLine0) };
        return project with { Lyrics = project.Lyrics with { Branches = project.Lyrics.Branches.SetItem(0, updatedBranch) } };
    }

    private static Project WithSampleChineseRuby(Project project)
    {
        var branch = project.Lyrics.Branches[0];
        var line0 = branch.Lines[0];
        if (line0.Tokens.Length < 3) return project;
        var ruby0 = RubyAnnotation.Create("ruby-zh-0", line0.Tokens[0].Id, "chén", language: "zh");
        var ruby1 = RubyAnnotation.Create("ruby-zh-1", line0.Tokens[1].Id, "guāng", language: "zh");
        var updatedLine0 = line0 with { RubyAnnotations = [ruby0, ruby1] };
        var updatedBranch = branch with { Lines = branch.Lines.SetItem(0, updatedLine0) };
        return project with { Lyrics = project.Lyrics with { Branches = project.Lyrics.Branches.SetItem(0, updatedBranch) } };
    }

    private static Project WithRepeatedChorus(Project project)
    {
        var branch = project.Lyrics.Branches[0];
        var lines = branch.Lines;
        for (int row = 0; row < lines.Length && row < 5; row++)
        {
            var line = lines[row];
            if (line.Tokens.Length < 2) continue;
            var t1 = line.Tokens[1];
            var updatedTokens = line.Tokens.SetItem(1, t1 with { Text = "光" });
            string text = string.Concat(updatedTokens.Select(t => t.Text));
            lines = lines.SetItem(row, line with { Text = text, Tokens = updatedTokens });
        }
        var updatedBranch = branch with { Lines = lines };
        return project with { Lyrics = project.Lyrics with { Branches = project.Lyrics.Branches.SetItem(0, updatedBranch) } };
    }
}
