using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Execution;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;
using MakoKaraGenerator.Application;

namespace MakoKaraGenerator.Export.Tests;

/// <summary>
/// Shared MixedPackage export helpers. Package Lazy must stay process-wide across split classes.
/// </summary>
public abstract class MixedPackageExportTestBase
{
    private protected static Project MaterialProject() => Project.Create("材质成片",Composition.Create(320,180,FrameRate.Fps30,outputDurationUs:700_000),
        LyricsDocument.Create([LyricLine.Create("row","歌词",new(0,700_000),TimingStatus.Edited,
            [LyricToken.Create("token","歌词",new(0,700_000),TimingStatus.Edited)])]),
        lyricStyle:LyricStyle.Default with {FontFamilyName="Noto Sans CJK SC",FontSizePx=40,Stroke=null,Shadow=null,Opacity=.7f});

    private protected static Task<CompiledEffectPackage> CompileMaterial(EffectPackageContents contents) => CompiledEffectPackage.CompileAsync(
        EffectPackageDefinition.Read(contents),new ScriptCompiler(Path.Combine(AppContext.BaseDirectory,"script-refs","net10.0")),
        new PackageImageValidator(),new PackageShaderValidator(),new PackageImageGraphValidator(),new PackageMaterialValidator());

    private protected const string Fingerprint = "mixed-package-export";

    private protected static readonly Lazy<Task<CompiledEffectPackage>> Package = new(async () =>
    {
        var definition = EffectPackageDefinition.Read(MixedEffectPackageFixture.Contents());
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var package = await CompiledEffectPackage.CompileAsync(definition, compiler, new PackageImageValidator(), new PackageShaderValidator(),
            new PackageImageGraphValidator(), new PackageMaterialValidator());
        Assert.True(package.Succeeded, string.Join('\n', package.Artifact.Diagnostics)); return package;
    });

    // 此适配仅先准备帧；全部目标分区、图执行和主画布合成都由正式 Render 完成。
    private protected sealed class PreparedPackagePipeline : IRenderPipeline, IDisposable
    {
        private readonly IEvaluatedFrameSource _source;
        private readonly ProjectSnapshot _snapshot;
        private readonly SkiaRenderPipeline _renderer;
        private readonly SceneImageEffectResources _resources;
        private readonly CompiledPackageGraphExports _graphs;
        public PreparedPackagePipeline(IEvaluatedFrameSource source, ProjectSnapshot snapshot, EffectPackageDefinition definition)
        {
            _source = source; _snapshot = snapshot; _graphs = CompiledPackageGraphExports.Compile(definition);
            var bounds = new GraphRect(0, 0, snapshot.Composition.CanvasWidth, snapshot.Composition.CanvasHeight);
            _resources = new([.. definition.Graphs.Select(graph => _graphs.CreateProgram(_graphs.Resources.GetGraph(graph.Id), bounds))], null,
                [.. definition.Materials.Select(material => _graphs.CreateMaterialProgram(_graphs.Resources.GetMaterial(material.Id), bounds))]);
            _renderer = new(null, null, null, _resources);
        }
        public string BackendName => "真实混合包的显式CPU出口";
        public GraphHandle? LastHandle { get; private set; }
        public MaterialHandle? LastMaterial { get; private set; }
        public RenderFrame Render(RenderRequest request)
        {
            var prepared = _source.PrepareAsync(request.TimeUs, request.TransparentBackground ? OutputMode.Transparent : OutputMode.Opaque,
                request.ResolveTarget()).AsTask().GetAwaiter().GetResult();
            if (!prepared.ImageEffects.IsEmpty) LastHandle = Assert.Single(prepared.ImageEffects).Binding.Graph;
            if (!prepared.Materials.IsEmpty) LastMaterial = prepared.Materials[0].Material.Handle;
            var actual = request with { Project = _snapshot, PreparedFrame = prepared };
            return _renderer.Render(actual);
        }
        public void Dispose() { _renderer.Dispose(); _resources.Dispose(); _graphs.Dispose(); }
    }
}
