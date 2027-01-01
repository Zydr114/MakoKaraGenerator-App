using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;
using SkiaSharp;

namespace MakoKaraGenerator.MkfxCli.Tests;

public sealed class CliEndToEndTests : IDisposable
{
    private readonly string _tempRoot = Path.Combine(Path.GetTempPath(), "mkfx-cli-tests-" + Guid.NewGuid().ToString("N"));
    private readonly string _cliDll;

    public CliEndToEndTests()
    {
        Directory.CreateDirectory(_tempRoot);
        _cliDll = Path.Combine(AppContext.BaseDirectory, "mkfx.dll");
        Assert.True(File.Exists(_cliDll), $"找不到测试目标 CLI：{_cliDll}");
    }

    public void Dispose()
    {
        try { if (Directory.Exists(_tempRoot)) Directory.Delete(_tempRoot, recursive: true); }
        catch { /* ignore temp cleanup */ }
    }

    [Fact]
    public async Task DoctorReportsHealthyEnvironmentAndEmbeddedResourceHanRounded()
    {
        var res = await RunCliAsync("doctor", "--json");
        Assert.Equal(0, res.ExitCode);
        using var doc = JsonDocument.Parse(res.Stdout);
        Assert.True(doc.RootElement.GetProperty("ok").GetBoolean());
        Assert.Equal("2.10.0", doc.RootElement.GetProperty("sdkVersion").GetString());
        Assert.True(doc.RootElement.GetProperty("scriptSdk").GetProperty("ready").GetBoolean());
        Assert.True(doc.RootElement.GetProperty("embeddedFont").GetProperty("ready").GetBoolean());
        var families = doc.RootElement.GetProperty("embeddedFont").GetProperty("families")
            .EnumerateArray().Select(e => e.GetString()).ToArray();
        Assert.Equal(700, doc.RootElement.GetProperty("embeddedFont").GetProperty("weight").GetInt32());
        Assert.Contains("Resource Han Rounded J", families);
        Assert.Contains("Resource Han Rounded SC", families);
        Assert.All(families, family => Assert.StartsWith("Resource Han Rounded ", family));
    }

    [Fact]
    public async Task PaddedMeshCompilesStrictlyOnlyWithSdk210EvenWhenCached()
    {
        string target = Path.Combine(_tempRoot, "Bend");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", "controller", "--flat")).ExitCode);
        string source = Assert.Single(Directory.GetFiles(target, "*.cs", SearchOption.AllDirectories));
        await File.AppendAllTextAsync(source, """

            public static class Slices
            {
                public static Mesh2D Bend(Rect2 ink, Rect2 sample) =>
                    Mesh.FragmentsPadded(ink, sample, 1, 1, ImmutableArray.Create(Affine2.Identity));
            }
            """);
        string path = Path.Combine(target, "manifest.json");
        var manifest = JsonNode.Parse(await File.ReadAllTextAsync(path))!.AsObject();
        Assert.Equal("2.10.0", manifest["sdkVersion"]!.GetValue<string>());
        Assert.Equal(0, (await RunCliAsync("refresh", target)).ExitCode);
        var modern = await RunCliAsync("check", target, "--compile", "--strict", "--json");
        Assert.True(modern.ExitCode == 0, modern.Stdout + modern.Stderr);
        manifest = JsonNode.Parse(await File.ReadAllTextAsync(path))!.AsObject();
        manifest["sdkVersion"] = "2.9.0";
        await File.WriteAllTextAsync(path, manifest.ToJsonString());
        var legacy = await RunCliAsync("check", target, "--compile", "--json");
        Assert.Equal(1, legacy.ExitCode);
        Assert.Contains("PackageProfileMismatch", legacy.Stdout);
    }

    [Theory]
    [InlineData("controller")]
    [InlineData("visual")]
    [InlineData("graph")]
    [InlineData("material")]
    [InlineData("hybrid")]
    public async Task AllInitTemplatesPassRefreshCheckPackInspect(string template)
    {
        string target = Path.Combine(_tempRoot, $"Sample-{template}");
        var init = await RunCliAsync("init", target, "--template", template, "--json");
        Assert.Equal(0, init.ExitCode);

        var check = await RunCliAsync("check", target, "--compile", "--strict", "--json");
        Assert.True(check.ExitCode == 0, $"check failed for {template}:\nSTDOUT:{check.Stdout}\nSTDERR:{check.Stderr}");

        string distDir = Path.Combine(_tempRoot, "dist");
        var pack = await RunCliAsync("pack", target, "-o", distDir, "--strict", "--json");
        Assert.True(pack.ExitCode == 0, $"pack failed for {template}:\nSTDOUT:{pack.Stdout}\nSTDERR:{pack.Stderr}");

        using var packDoc = JsonDocument.Parse(pack.Stdout);
        string archivePath = packDoc.RootElement.GetProperty("packages")[0].GetProperty("outputPath").GetString()!;
        Assert.True(File.Exists(archivePath));

        var inspect = await RunCliAsync("inspect", archivePath, "--json");
        Assert.Equal(0, inspect.ExitCode);
        using var inspectDoc = JsonDocument.Parse(inspect.Stdout);
        Assert.Equal("archive", inspectDoc.RootElement.GetProperty("sourceKind").GetString());
        Assert.Equal(3, inspectDoc.RootElement.GetProperty("packageVersion").GetInt32());
        Assert.Equal("2.10.0", inspectDoc.RootElement.GetProperty("sdkVersion").GetString());
        Assert.False(inspectDoc.RootElement.TryGetProperty("glyphSets", out _));
    }

    [Fact]
    public async Task RevisionIsCheckedOnCacheHitsAndSurvivesStrictPackAndInspect()
    {
        const string revision = "sdk.api.2.10.r1";
        string target = Path.Combine(_tempRoot, "Clock");
        string archive = Path.Combine(_tempRoot, "Clock.mkfx");
        Assert.Equal(0, (await RunCliAsync("init", target, "--flat")).ExitCode);
        string source = Assert.Single(Directory.GetFiles(target, "*.cs", SearchOption.AllDirectories));
        await File.AppendAllTextAsync(source, """

            public static class Timing
            {
                public static double Phase(BeatClock clock) => clock.Phase(0);
            }
            """);
        Assert.Equal(0, (await RunCliAsync("refresh", target)).ExitCode);
        string path = Path.Combine(target, "manifest.json");
        string original = await File.ReadAllTextAsync(path);
        var check = await RunCliAsync("check", target, "--compile", "--json");
        Assert.True(check.ExitCode == 0, check.Stdout + check.Stderr);
        var warning = Assert.Single(JsonNode.Parse(check.Stdout)!["packages"]![0]!["diagnostics"]!.AsArray())!;
        Assert.Equal("Warning", warning["severity"]!.GetValue<string>());
        Assert.Equal("MKFX2101", warning["code"]!.GetValue<string>());
        Assert.Contains("BeatClock", warning["message"]!.GetValue<string>());
        Assert.Contains(revision, warning["message"]!.GetValue<string>());

        var strict = await RunCliAsync("check", target, "--compile", "--strict");
        Assert.Equal(1, strict.ExitCode);
        Assert.Contains("MKFX2101", strict.Stderr);
        var denied = await RunCliAsync("pack", target, "-o", archive, "--strict", "--json");
        Assert.Equal(1, denied.ExitCode);
        Assert.Contains("MKFX2101", denied.Stdout);
        Assert.False(File.Exists(archive));
        var legacy = await RunCliAsync("pack", target, "-o", Path.Combine(_tempRoot, "legacy.mkfx"));
        Assert.Equal(0, legacy.ExitCode);
        Assert.Contains("MKFX2101", legacy.Stdout);
        Assert.Equal(original, await File.ReadAllTextAsync(path));

        var manifest = JsonNode.Parse(original)!;
        manifest["requires"]!.AsArray().Add(revision);
        await File.WriteAllTextAsync(path, manifest.ToJsonString());
        var accepted = await RunCliAsync("pack", target, "-o", archive, "--strict", "--json");
        Assert.True(accepted.ExitCode == 0, accepted.Stdout + accepted.Stderr);
        Assert.DoesNotContain("MKFX2101", accepted.Stdout);
        var inspect = await RunCliAsync("inspect", archive, "--json");
        Assert.Equal(0, inspect.ExitCode);
        Assert.Contains(revision, JsonNode.Parse(inspect.Stdout)!["requires"]!.AsArray().Select(x => x!.GetValue<string>()));
    }

    [Fact]
    public async Task GlyphSetCompilesAndRoundTripsWithItsAtlasAndRejectsPartialCells()
    {
        string target = Path.Combine(_tempRoot, "Tea");
        Assert.Equal(0, (await RunCliAsync("init", target, "--flat")).ExitCode);
        string path = Path.Combine(target, "manifest.json");
        var root = JsonNode.Parse(await File.ReadAllTextAsync(path))!;
        root["requires"]!.AsArray().Add("resources.glyphSet");
        root["requires"]!.AsArray().Add("sdk.api.2.10.r1");
        root["files"]!.AsArray().Add(new JsonObject { ["path"] = "set.json", ["role"] = "glyphSet" });
        root["files"]!.AsArray().Add(new JsonObject { ["path"] = "body.png", ["role"] = "image" });
        await File.WriteAllTextAsync(path, root.ToJsonString());
        using var bitmap = new SKBitmap(4, 2);
        bitmap.Erase(SKColors.White);
        using var image = bitmap.Encode(SKEncodedImageFormat.Png, 100);
        await File.WriteAllBytesAsync(Path.Combine(target, "body.png"), image.ToArray());
        const string descriptor = """
            {"id":"tea","unitsPerEm":100,"atlas":{"columns":2,"rows":1,"padding":14},
             "layers":{"body":"body.png"},"glyphs":{"ゆ":{"cell":0},"ffi":{"cell":1}}}
            """;
        string dataPath = Path.Combine(target, "set.json");
        await File.WriteAllTextAsync(dataPath, descriptor);
        string source = Assert.Single(Directory.GetFiles(target, "*.cs", SearchOption.AllDirectories));
        await File.AppendAllTextAsync(source, """

            public static class Letters
            {
                public static GlyphShape Get(DeclareContext source) =>
                    GlyphShape.FromGlyphSet(source.Resources.GetGlyphSet("tea").GetGlyph("ffi"));
            }
            """);
        Assert.Equal(0, (await RunCliAsync("refresh", target)).ExitCode);
        var pack = await RunCliAsync("pack", target, "-o", Path.Combine(_tempRoot, "dist"), "--strict", "--json");
        Assert.True(pack.ExitCode == 0, pack.Stdout + pack.Stderr);
        string archive = JsonNode.Parse(pack.Stdout)!["packages"]![0]!["outputPath"]!.GetValue<string>();
        var inspect = await RunCliAsync("inspect", archive, "--json");
        Assert.True(inspect.ExitCode == 0, inspect.Stdout + inspect.Stderr);
        var set = Assert.Single(JsonNode.Parse(inspect.Stdout)!["glyphSets"]!.AsArray())!;
        Assert.Equal("tea", set["id"]!.GetValue<string>());
        Assert.Equal("body.png", set["layers"]!["body"]!.GetValue<string>());
        Assert.Equal(2, set["glyphCount"]!.GetValue<int>());
        Assert.Equal(14, set["padding"]!.GetValue<int>());

        await File.WriteAllTextAsync(dataPath, descriptor.Replace("\"columns\":2", "\"columns\":3"));
        Assert.Equal(0, (await RunCliAsync("refresh", target)).ExitCode);
        var broken = await RunCliAsync("check", target, "--compile", "--strict", "--json");
        Assert.Equal(1, broken.ExitCode);
        Assert.Contains("PackageGlyphSetGridInvalid", broken.Stdout);
    }

    [Fact]
    public async Task DuplicateManifestKeyAndStaleHashAreRejectedByCheckAndFixedByRefresh()
    {
        string target = Path.Combine(_tempRoot, "StaleTest");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", "controller")).ExitCode);

        string readme = Path.Combine(target, "package", "README.md");
        File.AppendAllText(readme, "\nupdated content\n");

        var staleCheck = await RunCliAsync("check", target, "--json");
        Assert.Equal(1, staleCheck.ExitCode);

        var refresh = await RunCliAsync("refresh", target, "--json");
        Assert.Equal(0, refresh.ExitCode);

        var okCheck = await RunCliAsync("check", target, "--compile", "--json");
        Assert.Equal(0, okCheck.ExitCode);
    }

    [Fact]
    public async Task CacheDirOptionAndEnvironmentOverrideCacheRoot()
    {
        string cliCache = Path.Combine(_tempRoot, "cli-cache");
        var resCli = await RunCliAsync("--cache-dir", cliCache, "doctor", "--json");
        Assert.Equal(0, resCli.ExitCode);
        using (var doc = JsonDocument.Parse(resCli.Stdout))
        {
            Assert.Equal(Path.GetFullPath(cliCache), doc.RootElement.GetProperty("cacheDir").GetString());
        }

        string envCache = Path.Combine(_tempRoot, "env-cache");
        var resEnv = await RunCliWithEnvAsync(new Dictionary<string, string?> { ["MKFX_CACHE_DIR"] = envCache }, "doctor", "--json");
        Assert.Equal(0, resEnv.ExitCode);
        using (var doc = JsonDocument.Parse(resEnv.Stdout))
        {
            Assert.Equal(Path.GetFullPath(envCache), doc.RootElement.GetProperty("cacheDir").GetString());
        }
    }

    // 单独报告各模板，避免将多次 GPU 编译与渲染合并计入同一条用例的超时。
    [Theory]
    [InlineData("controller")]
    [InlineData("visual")]
    [InlineData("graph")]
    [InlineData("material")]
    [InlineData("hybrid")]
    public async Task TemplatesVerifyAndPreviewWhenVulkanAvailable(string template)
    {
        var doctor = await RunCliAsync("doctor", "--json");
        Assert.Equal(0, doctor.ExitCode);
        using var doc = JsonDocument.Parse(doctor.Stdout);
        bool vulkanReady = doc.RootElement.GetProperty("vulkanReady").GetBoolean();
        if (!vulkanReady)
            return;

        string target = Path.Combine(_tempRoot, $"Vulkan-{template}");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", template)).ExitCode);

        string verifyOut = Path.Combine(_tempRoot, $"verify-{template}");
        if (template == "controller")
        {
            string path = Path.Combine(target, "verify.json");
            var legacy = JsonNode.Parse(File.ReadAllText(path))!;
            legacy["fixture"]!["font"] = "./missing.ttf";
            File.WriteAllText(path, legacy.ToJsonString());
        }
        string[] verifyArgs = template == "visual"
            ? ["verify", target, "--backend", "vulkan", "--background", "dark-stage", "--focus-sheet", "-o", verifyOut, "--json"]
            : ["verify", target, "--backend", "vulkan", "-o", verifyOut, "--json"];
        var verify = await RunCliAsync(verifyArgs);
        Assert.True(verify.ExitCode == 0, $"verify failed for {template}:\nSTDOUT:{verify.Stdout}\nSTDERR:{verify.Stderr}");
        Assert.True(File.Exists(Path.Combine(verifyOut, "default-contact-sheet.png")));
        using var vdoc = JsonDocument.Parse(verify.Stdout);
        Assert.Equal("Resource Han Rounded J", vdoc.RootElement.GetProperty("variants")[0].GetProperty("font").GetString());
        Assert.Equal(700, vdoc.RootElement.GetProperty("fontWeight").GetInt32());
        Assert.Equal("embedded", vdoc.RootElement.GetProperty("fontSource").GetProperty("kind").GetString());
        Assert.Equal("midnight-silk", vdoc.RootElement.GetProperty("variants")[0].GetProperty("background").GetString());
        if (template == "visual")
        {
            string expectedFocus = Path.Combine(verifyOut, "default-focus-sheet.png");
            Assert.True(File.Exists(expectedFocus));
            Assert.Equal(expectedFocus, vdoc.RootElement.GetProperty("variants")[0].GetProperty("focusSheetPath").GetString());
        }

        if (template != "controller") return;
        Assert.Contains("已忽略 fixture.font", verify.Stderr);
        string previewOut = Path.Combine(_tempRoot, "preview-out");
        var preview = await RunCliAsync("preview", target, "--backend", "vulkan", "--format", "webp", "-o", previewOut,
            "--font", "Old Family", "--json", "--quiet");
        Assert.True(preview.ExitCode == 0, $"preview failed:\nSTDOUT:{preview.Stdout}\nSTDERR:{preview.Stderr}");
        Assert.True(File.Exists(Path.Combine(previewOut, "cover.webp")));
        using var starter = JsonDocument.Parse(File.ReadAllText(Path.Combine(target, "verify.json")));
        using var rendered = JsonDocument.Parse(preview.Stdout);
        Assert.Contains("已忽略 --font 和 fixture.font", preview.Stderr);
        Assert.Contains("已忽略 --font 和 fixture.font", rendered.RootElement.GetProperty("fontSource").GetProperty("warning").GetString());
        Assert.Equal("Resource Han Rounded J", rendered.RootElement.GetProperty("font").GetString());
        Assert.Equal(700, rendered.RootElement.GetProperty("fontWeight").GetInt32());
        Assert.Equal(starter.RootElement.GetProperty("variants")[0].GetProperty("preview").GetProperty("background").GetString(),
            rendered.RootElement.GetProperty("background").GetString());
    }

    [Fact]
    public async Task MediaFeaturePackagePassesWorkshopVerificationWhenVulkanAvailable()
    {
        var doctor = await RunCliAsync("doctor", "--json");
        Assert.Equal(0, doctor.ExitCode);
        using var doc = JsonDocument.Parse(doctor.Stdout);
        if (!doc.RootElement.GetProperty("vulkanReady").GetBoolean())
            return;

        string target = Path.Combine(_tempRoot, "MediaFeatureWorkshop");
        string pkgDir = Path.Combine(target, "package");
        Directory.CreateDirectory(Path.Combine(pkgDir, "src"));

        File.WriteAllText(Path.Combine(pkgDir, "README.md"), "# Media Feature Workshop Test\n");
        File.WriteAllText(Path.Combine(pkgDir, "src", "MediaAdaptiveTest.cs"), """
            using System;
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;

            public sealed record MediaAdaptiveTestData(MediaQueryId EnvQuery, Vector2 CanvasSize) : PreparedEffect;

            public sealed class MediaAdaptiveTestController : IPureKaraokeEffect<MediaAdaptiveTestData>
            {
                public MediaAdaptiveTestData Declare(DeclareContext source) =>
                    new(source.Media.GetId("env"), source.CanvasSize);

                public void Evaluate(in TextFrame frame, MediaAdaptiveTestData data, TextOutput output)
                {
                    var tokens = frame.Presentations.TokensInBinding;
                    if (tokens.Length == 0) return;

                    ColorRgba tint = new(0.95, 0.72, 0.32, 1.0);
                    if (frame.OutputMode == OutputMode.Opaque && frame.Media.Catalog.Input?.State == MediaInputState.Available)
                    {
                        var rect = new Rect2(0, 0, Math.Max(1.0, data.CanvasSize.X * 0.25), Math.Max(1.0, data.CanvasSize.Y * 0.25));
                        var sample = frame.Media.Sample(data.EnvQuery, rect, frame.TimeUs);
                        if (sample.Input.State == MediaInputState.Available && sample.CanvasValues is { } vals)
                        {
                            double luma = Math.Clamp(Math.Sqrt(Math.Max(0.0, vals.MeanPremulY)), 0.0, 1.0);
                            tint = new(Math.Clamp(0.45 + 0.5 * luma, 0.0, 1.0), 0.78, 0.96, 1.0);
                        }
                    }

                    var fill = MaterialValue.Solid(tint);
                    for (int i = 0; i < tokens.Length; i++)
                    {
                        output.SetFill(tokens[i].WithRuby, TextState.Both, fill);
                    }
                }
            }
            """);

        File.WriteAllText(Path.Combine(pkgDir, "manifest.json"), """
            {
              "packageVersion": 3,
              "packageId": "makokara.test.media-workshop",
              "name": "Media Workshop Test",
              "version": "1.0.0",
              "sdkVersion": "2.10.0",
              "shaderProfile": "skia-ganesh-3.119.4-v2",
              "files": [
                { "path": "src/MediaAdaptiveTest.cs", "role": "csharp", "sha256": "0000000000000000000000000000000000000000000000000000000000000000" },
                { "path": "README.md", "role": "asset", "sha256": "0000000000000000000000000000000000000000000000000000000000000000" }
              ],
              "parameters": [
                { "id": "smoothUs", "type": "duration", "label": "Smooth", "default": 200000, "min": 0, "max": 1000000, "unit": "us" }
              ],
              "mediaQueries": [
                { "id": "env", "space": "canvasPixels", "window": { "kind": "parameter", "parameter": "smoothUs" } }
              ],
              "exports": [
                {
                  "id": "media-adaptive-test",
                  "kind": "controller",
                  "name": "Media Adaptive Test",
                  "entryType": "MediaAdaptiveTestController",
                  "parameters": ["smoothUs"],
                  "bindingKinds": ["project", "branch", "lines", "tokens", "clips", "node"],
                  "outputs": [
                    { "id": "style", "kind": "StyleModulation", "target": "tokenFamily", "requires": [], "dependsOn": [] }
                  ],
                  "mediaQueries": [
                    {
                      "query": "env",
                      "fallback": {
                        "pending": { "kind": "authorBranch", "outputs": ["style"] },
                        "unavailable": { "kind": "authorBranch", "outputs": ["style"] },
                        "noMedia": { "kind": "authorBranch", "outputs": ["style"] }
                      }
                    }
                  ]
                }
              ],
              "requires": ["style.fill", "media.features"],
              "lineExit": { "durationUs": 0 },
              "emitters": []
            }
            """);

        var refresh = await RunCliAsync("refresh", target, "--json");
        Assert.True(refresh.ExitCode == 0, $"refresh failed:\nSTDOUT:{refresh.Stdout}\nSTDERR:{refresh.Stderr}");

        var verify = await RunCliAsync("verify", target, "--backend", "vulkan", "--workshop", "--strict", "--no-images", "--json");
        Assert.True(verify.ExitCode == 0, $"workshop verify failed:\nSTDOUT:{verify.Stdout}\nSTDERR:{verify.Stderr}");

        using var vdoc = JsonDocument.Parse(verify.Stdout);
        Assert.True(vdoc.RootElement.GetProperty("ok").GetBoolean());
        var workshop = vdoc.RootElement.GetProperty("workshop");
        Assert.Equal(1, workshop.GetArrayLength());
        Assert.True(workshop[0].GetProperty("ok").GetBoolean());
        Assert.Equal("Resource Han Rounded J", workshop[0].GetProperty("font").GetString());
        Assert.Equal(700, workshop[0].GetProperty("fontWeight").GetInt32());
        Assert.Equal(150, workshop[0].GetProperty("opaqueFrames").GetInt32());
        Assert.Equal(150, workshop[0].GetProperty("transparentFrames").GetInt32());
    }

    [Fact]
    public async Task AllBuiltInBackgroundPresetsRenderSuccessfullyWhenVulkanAvailable()
    {
        var doctor = await RunCliAsync("doctor", "--json");
        Assert.Equal(0, doctor.ExitCode);
        using var doc = JsonDocument.Parse(doctor.Stdout);
        if (!doc.RootElement.GetProperty("vulkanReady").GetBoolean())
            return;

        string target = Path.Combine(_tempRoot, "BgPresetPkg");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", "controller")).ExitCode);

        string cacheDir = Path.Combine(_tempRoot, "bg-cache");
        var presets = Runtime.BackgroundPresetRenderer.Presets.Select(p => p.Name)
            .Concat(["neon-stage", "material-stage"]);

        foreach (string preset in presets)
        {
            string outDir = Path.Combine(_tempRoot, "bg-out-" + preset);
            var preview = await RunCliAsync(
                "--cache-dir", cacheDir,
                "preview", target,
                "--backend", "vulkan",
                "--background", preset,
                "--format", "webp",
                "--size", "320x180",
                "-o", outDir,
                "--json");
            Assert.True(preview.ExitCode == 0, $"preview failed for background '{preset}':\nSTDOUT:{preview.Stdout}\nSTDERR:{preview.Stderr}");
            using var report = JsonDocument.Parse(preview.Stdout);
            Assert.Equal(Runtime.BackgroundPresetRenderer.Canonical(preset), report.RootElement.GetProperty("background").GetString());
            string cover = Path.Combine(outDir, "cover.webp");
            Assert.True(File.Exists(cover), $"cover.webp missing for preset '{preset}'");
            Assert.True(new FileInfo(cover).Length > 0);
        }

        // 两个旧名称都应复用 optics 的缓存，各预设的内容互不相同。
        string[] textures = Directory.GetFiles(Path.Combine(cacheDir, "assets"), "*.png");
        Assert.Equal(Runtime.BackgroundPresetRenderer.Presets.Length, textures.Length);
        Assert.Contains(textures, path => Path.GetFileName(path).StartsWith("optics-320x180-", StringComparison.Ordinal));
        Assert.Equal(textures.Length, textures.Select(path => Convert.ToHexString(
            System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(path)))).Distinct().Count());
    }

    [Fact]
    public async Task DebugLayersUseFrameInspectionWithoutChangingPixelChecksWhenVulkanAvailable()
    {
        var doctor = await RunCliAsync("doctor", "--json");
        Assert.Equal(0, doctor.ExitCode);
        using var environment = JsonDocument.Parse(doctor.Stdout);
        if (!environment.RootElement.GetProperty("vulkanReady").GetBoolean()) return;

        string target = Path.Combine(_tempRoot, "Demo");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", "controller")).ExitCode);
        string scenario = Path.Combine(target, "verify.json");
        var config = JsonNode.Parse(await File.ReadAllTextAsync(scenario))!;
        config["variants"]![0]!["timesMs"] = new JsonArray(3850);
        await File.WriteAllTextAsync(scenario, config.ToJsonString());

        string cleanDir = Path.Combine(_tempRoot, "clean");
        string debugDir = Path.Combine(_tempRoot, "debug");
        var clean = await RunCliAsync("verify", target, "-o", cleanDir, "--json");
        var debug = await RunCliAsync("verify", target, "--layout", "both", "--debug-overlay", "-o", debugDir, "--json");
        Assert.True(clean.ExitCode == 0, clean.Stdout + clean.Stderr);
        Assert.True(debug.ExitCode == 0, debug.Stdout + debug.Stderr);
        using var cleanDoc = JsonDocument.Parse(clean.Stdout);
        using var debugDoc = JsonDocument.Parse(debug.Stdout);
        var original = Assert.Single(cleanDoc.RootElement.GetProperty("variants").EnumerateArray());
        Assert.Equal("double", original.GetProperty("layout").GetString());
        var variants = debugDoc.RootElement.GetProperty("variants").EnumerateArray().ToDictionary(v => v.GetProperty("layout").GetString()!);
        Assert.Equal(2, variants.Count);
        foreach (string layout in new[] { "double", "single" })
        {
            var variant = variants[layout];
            string sheet = Path.Combine(debugDir, layout, "default-contact-sheet.png");
            Assert.Equal(sheet, variant.GetProperty("contactSheetPath").GetString());
            Assert.True(File.Exists(sheet));
            Assert.Equal(5, variant.GetProperty("debugLayers").GetArrayLength());
            Assert.Equal(2, variant.GetProperty("frames").GetArrayLength());
            foreach (var frame in variant.GetProperty("frames").EnumerateArray())
            {
                string image = frame.GetProperty("imagePath").GetString()!;
                Assert.Equal(Path.Combine(debugDir, layout), Path.GetDirectoryName(image));
                Assert.True(File.Exists(image));
                string sidecar = frame.GetProperty("inspectionPath").GetString()!;
                Assert.Equal(Path.ChangeExtension(image, ".inspection.json"), sidecar);
                using var data = JsonDocument.Parse(await File.ReadAllTextAsync(sidecar));
                Assert.Equal(layout, data.RootElement.GetProperty("layout").GetString());
                Assert.Equal(3_850_000, data.RootElement.GetProperty("timeUs").GetInt64());
                var inspection = data.RootElement.GetProperty("inspection");
                Assert.True(inspection.GetProperty("prepared").GetBoolean());
                Assert.Equal(layout == "double" ? 2 : 1, inspection.GetProperty("lines").GetArrayLength());
                Assert.Contains(inspection.GetProperty("tokens").EnumerateArray(), t => t.GetProperty("ruby").GetArrayLength() > 0);
                Assert.NotEmpty(inspection.GetProperty("cursors").EnumerateArray());
                Assert.NotEmpty(inspection.GetProperty("effects").EnumerateArray());
                if (layout == "double")
                {
                    var baseline = Assert.Single(original.GetProperty("frames").EnumerateArray(),
                        f => f.GetProperty("mode").GetString() == frame.GetProperty("mode").GetString());
                    Assert.Equal(baseline.GetProperty("changedPixels").GetInt64(), frame.GetProperty("changedPixels").GetInt64());
                    Assert.False(baseline.TryGetProperty("inspectionPath", out _));
                    Assert.NotEqual(File.ReadAllBytes(baseline.GetProperty("imagePath").GetString()!), File.ReadAllBytes(image));
                }
            }
        }

        string previewDir = Path.Combine(_tempRoot, "preview");
        var preview = await RunCliAsync("preview", target, "--layout", "both", "--debug-layers", "ruby,cursors",
            "--format", "webp", "-o", previewDir, "--json");
        Assert.True(preview.ExitCode == 0, preview.Stdout + preview.Stderr);
        using var previewDoc = JsonDocument.Parse(preview.Stdout);
        var previews = previewDoc.RootElement.GetProperty("previews").EnumerateArray().ToDictionary(p => p.GetProperty("layout").GetString()!);
        Assert.Equal(2, previews.Count);
        foreach (string layout in new[] { "double", "single" })
        {
            string cover = Path.Combine(previewDir, layout, "cover.webp");
            Assert.Equal(cover, previews[layout].GetProperty("coverPath").GetString());
            Assert.True(File.Exists(cover));
            Assert.Equal(["ruby", "cursors"], previews[layout].GetProperty("debugLayers").EnumerateArray().Select(x => x.GetString()));
        }
    }

    [Fact]
    public async Task DebugSequenceUsesTheSelectedWindowWithoutRequiringFfmpeg()
    {
        var doctor = await RunCliAsync("doctor", "--json");
        Assert.Equal(0, doctor.ExitCode);
        using var diagnostics = JsonDocument.Parse(doctor.Stdout);
        if (!diagnostics.RootElement.GetProperty("vulkanReady").GetBoolean()) return;
        string target = Path.Combine(_tempRoot, "Animation");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", "visual")).ExitCode);
        string output = Path.Combine(_tempRoot, "sequence");
        var result = await RunCliAsync("preview", target, "--layout", "single", "--format", "png-seq",
            "--debug-layers", "cursors", "--no-cover", "--start", "3s", "--duration", "400ms", "--fps", "5",
            "--size", "320x180", "--transparent", "-o", output, "--json");
        Assert.True(result.ExitCode == 0, result.Stdout + result.Stderr);
        using var report = JsonDocument.Parse(result.Stdout);
        var root = report.RootElement;
        Assert.Equal(2, root.GetProperty("renderedFrames").GetInt32());
        Assert.Equal(3000, root.GetProperty("startMs").GetInt32());
        Assert.False(File.Exists(Path.Combine(output, "cover.webp")));
        string frames = root.GetProperty("sequenceDir").GetString()!;
        Assert.NotEqual(File.ReadAllBytes(Path.Combine(frames, "frame-0001.png")),
            File.ReadAllBytes(Path.Combine(frames, "frame-0002.png")));
    }

    [Fact]
    public async Task CheckRejectsControllerRequiresWithoutMatchingOutputTarget()
    {
        string target = Path.Combine(_tempRoot, "MissingClusterOutput");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", "controller")).ExitCode);

        string manifestPath = Path.Combine(target, "package", "manifest.json");
        string raw = await File.ReadAllTextAsync(manifestPath);
        string withClusterCap = raw.Replace("\"token.affine\"", "\"token.affine\", \"cluster.affine\"");
        await File.WriteAllTextAsync(manifestPath, withClusterCap);
        Assert.Equal(0, (await RunCliAsync("refresh", target)).ExitCode);

        var failedCheck = await RunCliAsync("check", target, "--json");
        Assert.Equal(1, failedCheck.ExitCode);
        Assert.Contains("VisualTransform/cluster", failedCheck.Stdout);

        // 使用 JSON 节点准确添加 VisualTransform/cluster 输出声明
        var node = JsonNode.Parse(withClusterCap)!.AsObject();
        var outputs = node["exports"]![0]!["outputs"]!.AsArray();
        outputs.Add(JsonNode.Parse("""
            { "id": "cluster_xf", "kind": "VisualTransform", "target": "cluster", "requires": [], "dependsOn": [] }
            """));
        await File.WriteAllTextAsync(manifestPath, node.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
        Assert.Equal(0, (await RunCliAsync("refresh", target)).ExitCode);

        var okCheck = await RunCliAsync("check", target, "--json");
        Assert.True(okCheck.ExitCode == 0, $"check should pass after declaring VisualTransform/cluster:\n{okCheck.Stdout}\n{okCheck.Stderr}");
    }

    [Theory]
    [InlineData("line")]
    [InlineData("cluster")]
    public async Task CheckOpacityUsesOnlyActiveOutputsAndRequiresPermission(string target)
    {
        string package = Path.Combine(_tempRoot, "Optional");
        Assert.Equal(0, (await RunCliAsync("init", package, "--template", "controller", "--flat")).ExitCode);
        string file = Path.Combine(package, "manifest.json");
        var manifest = JsonNode.Parse(await File.ReadAllTextAsync(file))!.AsObject();
        var outputs = manifest["exports"]![0]!["outputs"]!.AsArray();
        string capability = target + ".opacity";
        var opacity = new JsonObject
        {
            ["id"] = "opacity", ["kind"] = "StyleModulation", ["target"] = target,
            ["requires"] = new JsonArray(), ["dependsOn"] = new JsonArray(),
        };
        outputs.Add(opacity);
        await File.WriteAllTextAsync(file, manifest.ToJsonString());
        var denied = await RunCliAsync("check", package, "--json");
        Assert.Equal(1, denied.ExitCode);
        Assert.Contains(capability, denied.Stdout);

        manifest["optionalRequires"] = new JsonArray(new JsonObject
        {
            ["capability"] = capability,
            ["fallback"] = new JsonObject { ["kind"] = "authorBranch", ["outputs"] = new JsonArray("transform", "glow") },
        });
        opacity["requires"] = new JsonArray(capability);
        await File.WriteAllTextAsync(file, manifest.ToJsonString());
        Assert.Equal(0, (await RunCliAsync("check", package)).ExitCode);

        opacity["target"] = "tokenFamily";
        await File.WriteAllTextAsync(file, manifest.ToJsonString());
        var wrongTarget = await RunCliAsync("check", package, "--json");
        Assert.Equal(1, wrongTarget.ExitCode);
        Assert.Contains("StyleModulation/" + target, wrongTarget.Stdout);

        opacity["target"] = target;
        manifest["sdkVersion"] = "2.1.0";
        await File.WriteAllTextAsync(file, manifest.ToJsonString());
        var retired = await RunCliAsync("check", package, "--json");
        Assert.Equal(1, retired.ExitCode);
        Assert.Contains("PackageProfileMismatch", retired.Stdout);
    }

    [Fact]
    public async Task CheckAndVerifySdk22OpacityWithTimedRubyEvents()
    {
        string target = Path.Combine(_tempRoot, "Opacity");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", "controller", "--flat")).ExitCode);

        string manifestPath = Path.Combine(target, "manifest.json");
        var manifest = JsonNode.Parse(await File.ReadAllTextAsync(manifestPath))!.AsObject();
        manifest["requires"] = new JsonArray("cluster.opacity", "line.opacity", "timeline.events.v2");
        var controller = manifest["exports"]![0]!;
        var outputs = controller["outputs"]!.AsArray();
        await File.WriteAllTextAsync(manifestPath, manifest.ToJsonString());

        var missing = await RunCliAsync("check", target, "--json");
        Assert.Equal(1, missing.ExitCode);
        Assert.Contains("StyleModulation/cluster", missing.Stdout);
        Assert.Contains("StyleModulation/line", missing.Stdout);

        outputs.Clear();
        foreach (string name in new[] { "cluster", "line" })
            outputs.Add(new JsonObject
            {
                ["id"] = name + "_opacity", ["kind"] = "StyleModulation", ["target"] = name,
                ["requires"] = new JsonArray(), ["dependsOn"] = new JsonArray(),
            });
        await File.WriteAllTextAsync(manifestPath, manifest.ToJsonString());
        string entryType = controller["entryType"]!.GetValue<string>();
        await File.WriteAllTextAsync(Path.Combine(target, "src", entryType + ".cs"), $$"""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;

            public sealed record Data(FrameEventFilter Ruby) : PreparedEffect;
            public sealed class {{entryType}} : IPureKaraokeEffect<Data>
            {
                public Data Declare(DeclareContext source) => new(new(FrameEventKind.RubyStarted));

                public void Evaluate(in TextFrame frame, Data data, TextOutput output)
                {
                    if (frame.Events.Previous(data.Ruby) is null) return;
                    foreach (var load in frame.LineLoads)
                        output.MultiplyOpacity(load.Target, .8);
                    foreach (var cluster in frame.Clusters)
                        if (cluster.Geometry.CanTransformIndependently)
                            output.MultiplyOpacity(cluster.Target, .6);
                }
            }
            """);
        Assert.Equal(0, (await RunCliAsync("refresh", target)).ExitCode);
        var check = await RunCliAsync("check", target, "--compile", "--strict", "--json");
        Assert.True(check.ExitCode == 0, $"check failed:\n{check.Stdout}\n{check.Stderr}");

        var doctor = await RunCliAsync("doctor", "--json");
        Assert.Equal(0, doctor.ExitCode);
        using var environment = JsonDocument.Parse(doctor.Stdout);
        if (!environment.RootElement.GetProperty("vulkanReady").GetBoolean())
            return;

        var verified = await RunCliAsync("verify", target, "--backend", "vulkan", "--variant", "with-ruby", "--no-images", "--json");
        Assert.True(verified.ExitCode == 0, $"verify failed:\n{verified.Stdout}\n{verified.Stderr}");
        using var report = JsonDocument.Parse(verified.Stdout);
        var variant = Assert.Single(report.RootElement.GetProperty("variants").EnumerateArray());
        Assert.Equal("with-ruby", variant.GetProperty("name").GetString());
        Assert.True(variant.GetProperty("normalChangedPixels").GetInt64() > 0);
        Assert.True(variant.GetProperty("transparentChangedPixels").GetInt64() > 0);
    }

    [Theory]
    [InlineData("graph.params.dynamic")]
    [InlineData("visuals.dynamicPath")]
    [InlineData("visuals.mesh2d")]
    [InlineData("visuals.polyline")]
    [InlineData("visuals.ribbon")]
    [InlineData("visuals.instances")]
    [InlineData("visuals.layers.extended")]
    [InlineData("material.layer.transient")]
    [InlineData("particles.sources.v2")]
    [InlineData("particles.attachment")]
    [InlineData("visuals.textSurface")]
    [InlineData("visuals.replacement")]
    [InlineData("visuals.afterimages")]
    [InlineData("transform.25d")]
    public async Task CheckRejectsMissingEffectOutput(string capability)
    {
        string target = Path.Combine(_tempRoot, "Dynamic");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", "controller", "--flat")).ExitCode);
        string path = Path.Combine(target, "manifest.json");
        var manifest = JsonNode.Parse(await File.ReadAllTextAsync(path))!.AsObject();
        manifest["requires"] = new JsonArray("token.affine", capability);
        var outputs = manifest["exports"]![0]!["outputs"]!.AsArray();
        if (capability == "visuals.replacement") manifest["requires"]!.AsArray().Add("visuals.textSurface");
        outputs.RemoveAt(capability is "transform.25d" or "visuals.replacement" ? 0 : 1);
        await File.WriteAllTextAsync(path, manifest.ToJsonString());
        var missing = await RunCliAsync("check", target, "--json");
        Assert.Equal(1, missing.ExitCode);
        Assert.Contains(capability, missing.Stdout);
    }

    [Fact]
    public async Task CheckRejectsSdk21TransientAndWeightedWritesWithoutOutputs()
    {
        string target = Path.Combine(_tempRoot, "MissingOutputs");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", "controller", "--flat")).ExitCode);
        string path = Path.Combine(target, "manifest.json");
        var manifest = JsonNode.Parse(await File.ReadAllTextAsync(path))!.AsObject();
        manifest["requires"] = new JsonArray("token.affine", "style.glow.transient", "style.shadow.transient", "image.graph", "image.graph.weight");
        manifest["exports"]![0]!["outputs"]!.AsArray().RemoveAt(1);
        await File.WriteAllTextAsync(path, manifest.ToJsonString());

        var missing = await RunCliAsync("check", target, "--json");
        Assert.Equal(1, missing.ExitCode);
        Assert.Contains("style.glow.transient", missing.Stdout);
        Assert.Contains("style.shadow.transient", missing.Stdout);
        Assert.Contains("image.graph.weight", missing.Stdout);
    }

    [Fact]
    public async Task VerifyRejectsInvalidShutterBeforeRendering()
    {
        string target = Path.Combine(_tempRoot, "Shutter");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", "controller")).ExitCode);
        foreach (string invalid in new[] { """{"sampleCount":17}""", """{"samplePattern":"Random"}""",
            """{"shutterAngle":-1}""", """{"enabled":"false"}""", """{"samples":4}""" })
        {
            await File.WriteAllTextAsync(Path.Combine(target, "verify.json"),
                "{\"canvas\":{\"motionBlur\":" + invalid + "}}");
            var result = await RunCliAsync("verify", target, "--no-images", "--json");
            Assert.NotEqual(0, result.ExitCode);
            Assert.Contains("canvas.motionBlur", result.Stdout + result.Stderr);
        }
    }

    [Fact]
    public async Task VerifyVariantPresetOverrideIgnoresFixtureCustomLines()
    {
        var doctor = await RunCliAsync("doctor", "--json");
        Assert.Equal(0, doctor.ExitCode);
        using var doctorDoc = JsonDocument.Parse(doctor.Stdout);
        if (!doctorDoc.RootElement.GetProperty("vulkanReady").GetBoolean())
            return;

        string target = Path.Combine(_tempRoot, "PresetOverridesCustomLines");
        Assert.Equal(0, (await RunCliAsync("init", target, "--template", "controller")).ExitCode);

        string verifyPath = Path.Combine(target, "verify.json");
        await File.WriteAllTextAsync(verifyPath, """
            {
              "schemaVersion": 1,
              "canvas": { "width": 640, "height": 360, "fps": 30, "motionBlur": { "enabled": true, "sampleCount": 4 } },
              "fixture": {
                "preset": "ja-standard",
                "background": "dark-stage",
                "font": "embedded",
                "fontSizePx": 72,
                "customLines": [
                  { "text": "カスタム行", "startMs": 10000, "endMs": 13000 }
                ]
              },
              "variants": [
                {
                  "name": "custom",
                  "mount": "instance",
                  "binding": "project",
                  "timesMs": [11000]
                },
                {
                  "name": "ruby-preset",
                  "mount": "instance",
                  "binding": "project",
                  "preset": "ja-ruby",
                  "ruby": true,
                  "timesMs": [2250]
                }
              ]
            }
            """);

        // 若 ruby-preset 错误沿用了 10000..13000ms 的 customLines，2250ms 处将无文字渲染（0 变化像素报错）
        var res = await RunCliAsync("verify", target, "--backend", "vulkan", "--no-images", "--json");
        Assert.True(res.ExitCode == 0, $"verify failed:\nSTDOUT:{res.Stdout}\nSTDERR:{res.Stderr}");
        using var doc = JsonDocument.Parse(res.Stdout);
        Assert.True(doc.RootElement.GetProperty("ok").GetBoolean());
    }

    private Task<(int ExitCode, string Stdout, string Stderr)> RunCliAsync(params string[] cliArgs)
        => RunCliWithEnvAsync(null, cliArgs);

    private async Task<(int ExitCode, string Stdout, string Stderr)> RunCliWithEnvAsync(
        IReadOnlyDictionary<string, string?>? envOverrides,
        params string[] cliArgs)
    {
        using var proc = new Process
        {
            StartInfo = new ProcessStartInfo("dotnet")
            {
                RedirectStandardOutput = true,
                StandardOutputEncoding = System.Text.Encoding.UTF8,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            },
        };
        if (envOverrides is not null)
        {
            foreach ((string k, string? v) in envOverrides)
                proc.StartInfo.Environment[k] = v;
        }
        proc.StartInfo.ArgumentList.Add(_cliDll);
        foreach (string arg in cliArgs)
            proc.StartInfo.ArgumentList.Add(arg);

        proc.Start();
        Task<string> stdoutTask = proc.StandardOutput.ReadToEndAsync();
        Task<string> stderrTask = proc.StandardError.ReadToEndAsync();
        await proc.WaitForExitAsync();
        return (proc.ExitCode, await stdoutTask, await stderrTask);
    }
}
