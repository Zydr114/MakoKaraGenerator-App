using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Execution;
using System.Text.Json;
using MakoKaraGenerator.Core.Lyrics;
using ObjectLayerAssembly = MakoKaraGenerator.Rendering.Skia.SkiaRenderPipeline.ObjectLayerAssembly;
using ObjectPartKind = MakoKaraGenerator.Rendering.Skia.SkiaRenderPipeline.ObjectPartKind;
using ObjectRenderPlan = MakoKaraGenerator.Rendering.Skia.SkiaRenderPipeline.ObjectRenderPlan;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Scripting.Compilation;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>
/// Shared helpers for PerfFixturePackageTests shards (xUnit class-level parallelism).
/// </summary>
public abstract class PerfFixturePackageTestBase
{
    private protected static bool IsRubyPart(SceneColorPart part)
        => part is SceneColorPart.RubyGlow or SceneColorPart.RubyStroke or SceneColorPart.RubyShadow or SceneColorPart.RubyFill;

    private protected const long TimeUs = 1_250_000;

    private protected static readonly GraphRect Canvas = new(0, 0, 640, 360);

    private protected sealed class NoCompiler : IScriptCompilationService
    {
        private readonly ScriptCompiler _real = new(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        public ScriptCompilationIdentity Identity => _real.Identity;
        public Task<ScriptCompilationResult> CompileAsync(IEnumerable<ScriptSource> sources, IEnumerable<string> entryTypes, CancellationToken cancellationToken = default)
            => throw new InvalidOperationException("resource-only fixture must never compile a DLL");
    }

    private protected static async Task<(RenderFrame Image, RenderMaterialDiagnostic[] Diagnostics)> RenderMediaMaterial(string name, string export,
        BackgroundSource backgroundSource, IBackgroundFrameSourceResolver? resolver)
    {
        var package = await Read(name);
        var material = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, export, EffectParameterOverrides.Parse("{}"));
        var project = Plain(package, []);
        project = project with
        {
            Background = backgroundSource,
            StyleOverride = LyricStyleOverride.FromStyle(project.LyricStyle with { UnsungFill = new() { Material = material }, SungFill = new() { Material = material } }),
        };
        var compiled = await Compile(project);
        var snapshot = ProjectSnapshot.FromProject(project);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(TimeUs, OutputMode.Opaque, RenderTarget.FromComposition(snapshot.Composition));
        var compiledPackage = Assert.Single(compiled.Packages);
        using var native = CompiledPackageGraphExports.Compile(compiledPackage.Definition);
        using var resources = new SceneImageEffectResources([], null, [native.CreateMaterialProgram(compiledPackage.Resources.GetMaterial(export), Canvas)]);
        using var renderer = new SkiaRenderPipeline(null, resolver, null, resources);
        var image = renderer.Render(RenderRequest.At(snapshot, TimeUs) with { PreparedFrame = frame });
        return (image, [.. image.MaterialDiagnostics]);
    }

    /// <summary>像视频一样每次返回同一张可变位图，并记下被取帧的次数。</summary>
    /// <remarks>颜色为 null 时模拟「该时刻无帧」。</remarks>
    private protected sealed class CountingBackground : IBackgroundFrameSourceResolver, IBackgroundFrameSource
    {
        private readonly SKBitmap? _bitmap;
        public CountingBackground(SKColor? color)
        {
            if (color is not { } value) return;
            _bitmap = new(new SKImageInfo(64, 36, SKColorType.Bgra8888, SKAlphaType.Unpremul));
            _bitmap.Erase(value);
        }
        public int Calls { get; private set; }
        public IBackgroundFrameSource? Resolve(BackgroundSource background) => this;
        public SKBitmap? GetFrame(long timeUs) { Calls++; return _bitmap; }
        public void Dispose() => _bitmap?.Dispose();
    }

    private protected static async Task<byte[]> RenderGraph(EffectPackageContents package, string? export, object? parameters)
    {
        ProjectEffectInstance[] instances = export is null ? [] : [new()
        {
            Id = "graph", Name = "graph", PackageId = package.PackageId, Revision = package.Revision, ExportId = export,
            Subscription = new("project"), Parameters = EffectParameterOverrides.Parse(JsonSerializer.Serialize(parameters)),
        }];
        var project = Plain(package, instances);
        var snapshot = ProjectSnapshot.FromProject(project);
        if (export is null)
        {
            using var plain = new SkiaRenderPipeline().Render(RenderRequest.At(snapshot, TimeUs) with { TransparentBackground = true });
            return plain.PixelMemory.ToArray();
        }
        var compiled = await Compile(project);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(TimeUs, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition));
        using var native = CompiledPackageGraphExports.Compile(Assert.Single(compiled.Packages).Definition);
        using var resources = new SceneImageEffectResources([native.CreateProgram(native.Resources.GetGraph(export), Canvas)], null, []);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);
        using var image = renderer.Render(RenderRequest.At(snapshot, frame.TimeUs) with { PreparedFrame = frame, TransparentBackground = true });
        return image.PixelMemory.ToArray();
    }

    private protected static Project Plain(EffectPackageContents package, ProjectEffectInstance[] instances)
    {
        var line = LyricLine.Create("line", "AB", new(0, 602_000_000), TimingStatus.Edited,
            [LyricToken.Create("token", "AB", new(0, 602_000_000), TimingStatus.Edited)]);
        return Project.Create("Perf fixture", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 603_000_000),
            LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with { FontFamilyName = "DejaVu Sans", FontSizePx = 64,
                SungColor = RgbaColor.White, UnsungColor = RgbaColor.White, Stroke = null, Shadow = null, Glow = null }))
            with { Effects = new([package], instances) };
    }

    private protected static async Task<CompiledProjectEffects> Compile(Project project)
    {
        var compiled = await CompiledProjectEffects.CompileAsync(project, new NoCompiler(), new PackageImageValidator(),
            new PackageShaderValidator(), new PackageImageGraphValidator(), new PackageMaterialValidator());
        Assert.True(compiled.Succeeded); return compiled;
    }

    private protected static HashSet<(byte, byte, byte, byte)> Pixels(byte[] bgra)
    {
        var set = new HashSet<(byte, byte, byte, byte)>();
        for (int i = 0; i < bgra.Length; i += 4) set.Add((bgra[i], bgra[i + 1], bgra[i + 2], bgra[i + 3]));
        return set;
    }

    private protected static Task<EffectPackageContents> Read(string name)
        => EffectPackageStorage.ReadSupportedDirectoryAsync(Path.Combine(AppContext.BaseDirectory, "effect-packages-v2-perf", name));
}
