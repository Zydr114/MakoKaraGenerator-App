using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Execution;
using Fx = MakoKaraGenerator.Scripting;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Time;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>
/// Shared helpers for MixedEffectPackageTests shards (xUnit class-level parallelism).
/// </summary>
public abstract class MixedEffectPackageTestBase
{
    private protected static SceneImageEffectResources MaterialResources(CompiledPackageGraphExports native, CompiledEffectPackage package, GraphRect bounds)
        => new([native.CreateProgram(package.Resources.GetGraph("tint"), bounds)], null,
            [native.CreateMaterialProgram(package.Resources.GetMaterial("ink"), bounds)]);

    private protected static void RequireCapabilities(JsonObject manifest, params string[] capabilities)
    {
        var requires = manifest["requires"]!.AsArray();
        foreach (string capability in capabilities)
            if (!requires.Any(node => node?.GetValue<string>() == capability)) requires.Add(capability);
    }

    private protected static string UniformSource(string calls) => MixedEffectPackageFixture.MaterialSource.Replace(
        "output.SetFill(token.WithRuby, TextState.Both, material);", "{\noutput.SetFill(token.WithRuby, TextState.Both, material);\n" + calls + "\n}");

    private protected static async Task<(byte[] Pixels, PreparedRenderFrame Frame)> RenderUniform(CompiledEffectPackage package,
        long timeUs = 1_000_000, int density = 1)
    {
        var snapshot = Snapshot(); var output = new RenderTarget { PixelWidth = 640 * density, PixelHeight = 360 * density };
        await using var source = await new PureFrameSourceFactory([package.CreateEffect("controller", new("uniform"), new Fx.EffectBinding.Project(), 1)],
            Fingerprint, static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await source.PrepareAsync(timeUs, Fx.OutputMode.Transparent, output);
        using var native = CompiledPackageGraphExports.Compile(package.Definition);
        using var resources = MaterialResources(native, package, new(0, 0, 640, 360));
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);
        using var rendered = renderer.Render(RenderRequest.At(snapshot, timeUs) with { PreparedFrame = frame, Target = output, TransparentBackground = true });
        return (rendered.PixelMemory.ToArray(), frame);
    }

    private protected const string Fingerprint = "mixed-package";

    private protected static ScriptCompiler Compiler() => new(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));

    private protected static Task<CompiledEffectPackage> Compile(EffectPackageContents contents)
        => CompiledEffectPackage.CompileAsync(EffectPackageDefinition.Read(contents), Compiler(), new PackageImageValidator(),
            new PackageShaderValidator(), new PackageImageGraphValidator(), new PackageMaterialValidator());

    private protected static ProjectSnapshot Snapshot() => ProjectSnapshot.FromProject(Project.Create("混合包", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 5_000_000),
        LyricsDocument.Create([LyricLine.Create("row", "歌", new(0, 5_000_000), TimingStatus.Edited,
            [LyricToken.Create("token", "歌", new(0, 4_000_000), TimingStatus.Edited)]) with { RubyAnnotations = [RubyAnnotation.Create("ruby", "token", "か")] }]),
        lyricStyle: LyricStyle.Default with { FontFamilyName = "Noto Sans CJK SC", FontSizePx = 64, Stroke = null, Shadow = null, Opacity = .7f }))
        with { EffectInputsFingerprint = Fingerprint };

    private protected static byte[] Bytes(SkiaGraphSurface surface) { using var bitmap = SKBitmap.FromImage(surface.Image); return bitmap.Bytes; }
}
