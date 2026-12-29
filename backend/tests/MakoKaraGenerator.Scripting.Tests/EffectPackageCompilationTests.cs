using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Loading;
using MakoKaraGenerator.Scripting.V2;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class EffectPackageCompilationTests
{
    [Fact]
    public async Task 留边切片在当前补丁间共享缓存且旧包在编译前被拒绝()
    {
        using TemporaryDirectory temp = new();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"), temp.FilePath("cache"));
        const string helper = """

            public static class Helper
            {
                public static Mesh2D Sample(Rect2 bounds) =>
                    Mesh.FragmentsPadded(bounds, bounds, 1, 1, System.Collections.Immutable.ImmutableArray.Create(Affine2.Identity));
            }
            """;
        Task<ScriptCompilationResult> Compile(string sdk, string extra)
        {
            var files = V2PackageTestHelper.Files(source: V2PackageTestHelper.EffectSource + extra);
            var manifest = V2PackageTestHelper.Manifest(files);
            manifest["sdkVersion"] = sdk;
            var contents = EffectPackageContents.CreateSupported(V2PackageTestHelper.Bytes(manifest), V2PackageTestHelper.Inputs(files));
            return compiler.CompileAsync(EffectPackageSources.Read(contents), ["PackEffect"]);
        }

        var modern = await Compile("2.10.0", helper);
        Assert.True(modern.Succeeded, string.Join('\n', modern.Diagnostics));
        Assert.Empty(modern.Diagnostics);
        Assert.Equal(modern.ArtifactHash, (await Compile("2.10.7", helper)).ArtifactHash);
        var error = await Assert.ThrowsAsync<EffectPackageException>(() => Compile("2.9.7", helper));
        Assert.Equal("PackageProfileMismatch", error.Code);
    }

    [Fact]
    public async Task 分享包移走原目录后实际离线编译并调用SDK且图片变化不重编译()
    {
        using TemporaryDirectory temp = new(); string source = temp.FilePath("editable"); V2PackageTestHelper.WriteDirectory(source);
        var original = await EffectPackageTransfer.ReadDirectoryAsync(source, EffectPackageProfiles.V2);
        string share = temp.FilePath("share.mkfx"); await EffectPackageTransfer.WriteArchiveAsync(share, original);
        Directory.Move(source, temp.FilePath("moved")); var imported = await EffectPackageTransfer.ReadArchiveAsync(share, EffectPackageProfiles.V2);
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var compiled = await compiler.CompileAsync(EffectPackageSources.Read(imported)); Assert.True(compiled.Succeeded, string.Join('\n', compiled.Diagnostics));
        var changedResource = V2PackageTestHelper.Contents(9); var sameCode = await compiler.CompileAsync(EffectPackageSources.Read(changedResource));
        Assert.NotEqual(imported.Revision, changedResource.Revision); Assert.Equal(compiled.ArtifactHash, sameCode.ArtifactHash);
        Assert.True(compiled.PeImage.AsSpan().SequenceEqual(sameCode.PeImage.AsSpan()));
        using ScriptModule module = new(compiled.PeImage.AsMemory(), compiled.PdbImage.AsMemory());
        AssertScale(module.CreateInstance<IPureKaraokeEffect>("PackEffect"),
            new([new("peak", new ParameterValue.Number(1.5))]), 1.5);
    }

    [Fact]
    public async Task SDK210原版逐字强调入口能经宿主执行声明和求值()
    {
        var definition = V2PackageTestHelper.WordEmphasis();
        Assert.Equal("2.10.0", definition.Contents.Profile.SdkVersion);
        string references = Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0");
        var package = await CompiledEffectPackage.CompileAsync(definition, new ScriptCompiler(references));
        var instance = package.CreateEffect("word-emphasis", new("word"), new EffectBinding.Project(), 123);
        Execute(package.Artifact.PeImage.AsMemory());

        // tools/check-sdk-210-compat.py 提供原版 SDK。只读取其元数据，实际执行始终绑定当前宿主。
        if (Environment.GetEnvironmentVariable("MAKO_TEST_SDK_210_REFERENCE") is { Length: > 0 } baseline)
        {
            var old = CSharpCompilation.Create("WordEmphasis210",
                EffectPackageSources.Read(definition.Contents).Select(source => CSharpSyntaxTree.ParseText(source.Text)),
                Directory.EnumerateFiles(references, "*.dll").Append(baseline).Select(path => MetadataReference.CreateFromFile(path)),
                new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
            using MemoryStream bytes = new();
            var result = old.Emit(bytes);
            Assert.True(result.Success, string.Join('\n', result.Diagnostics));
            Execute(bytes.ToArray());
        }

        void Execute(ReadOnlyMemory<byte> pe)
        {
            using ScriptModule module = new(pe);
            // 默认峰值 1.25，半程 ease-out 为 0.875。
            AssertScale(module.CreateInstance<IPureKaraokeEffect>("WordEmphasis"), instance.Parameters, 1.21875);
        }
    }

    private static void AssertScale(IPureKaraokeEffect effect, ParameterValues parameters, double expected)
    {
        TokenFamilyTarget target = new(new("token"), new("binding"));
        TokenGeometrySample geometry = new() { WithRuby = target, BaseOnly = new(target.TokenId, target.BindingId), BranchId = new("branch"), LineId = new("line"),
            BaseGeometry = new() { AdvanceBounds = new(10, 20, 30, 40), Baseline = new(10, 35), BaseWorldMatrix = Affine2.Identity, CanTransformIndependently = true },
            FamilyGeometry = new() { AdvanceBounds = new(10, 20, 30, 40), Baseline = new(10, 35), BaseWorldMatrix = Affine2.Identity } };
        FrameToken token = new() { TokenId = target.TokenId, BindingId = target.BindingId, BranchId = geometry.BranchId, LineId = geometry.LineId, SourceText = "字",
            WithRuby = target, BaseOnly = geometry.BaseOnly, Performance = new(new(0, 1_000_000), 1_000_000, 500_000, .5, true, false, ProgressSource.Token) };
        ContentCatalog catalog = new([], [], [], []);
        SceneCatalog scene = new(catalog, [], [], [], []);
        var legacy = new TextFrameHostInputs(500_000, BaselineStyles.Empty, new() { TokensInBinding = [token] },
            [geometry], [], [], [], new EffectBinding.Tokens([target.TokenId]), OutputMode.Opaque);
        DeclareContext declare = new(catalog, scene, parameters, AudioFeatures.NotAnalyzed, ResourceCatalog.Empty, 1, TimelineIndex.Empty, new(640, 360), new("instance"));
        PreparedEffect prepared = effect.Declare(declare);
        TextFrame frame = new(declare, legacy);
        TextOutput output = new(in frame, ["token.affine"]); effect.Evaluate(in frame, prepared, output);
        var write = Assert.IsType<TextWrite.Transform>(Assert.Single(output.Complete().Writes));
        var family = Assert.IsType<TextTarget.Family>(write.Target); Assert.Equal(target, family.Value); Assert.Equal(expected, write.LocalMatrix.A);
        Assert.Equal(geometry.BaseGeometry.AdvanceBounds.Center, write.LocalMatrix.Map(geometry.BaseGeometry.AdvanceBounds.Center));
    }
    [Fact]
    public void 无源码不伪造控制器且投影保留包内诊断路径()
    {
        var sources = EffectPackageSources.Read(V2PackageTestHelper.Contents()); Assert.Equal("src/PackEffect.cs", Assert.Single(sources).Path);
        var files = V2PackageTestHelper.Files(); files.Remove("src/PackEffect.cs");
        var content = EffectPackageContents.Create(V2PackageTestHelper.Bytes(V2PackageTestHelper.Manifest(files)), V2PackageTestHelper.Inputs(files), EffectPackageProfiles.V2);
        Assert.Equal("PackageCSharpMissing", Assert.Throws<EffectPackageException>(() => EffectPackageSources.Read(content)).Code);
    }
    [Fact]
    public async Task 包内源码错误仍给出真实文件行列且不发布DLL()
    {
        using TemporaryDirectory temp = new(); var files = V2PackageTestHelper.Files(); files["src/PackEffect.cs"] = System.Text.Encoding.UTF8.GetBytes("public class PackEffect {\n invalid !!!\n}");
        var contents = EffectPackageContents.Create(V2PackageTestHelper.Bytes(V2PackageTestHelper.Manifest(files)), V2PackageTestHelper.Inputs(files), EffectPackageProfiles.V2);
        string share = temp.FilePath("broken.mkfx"); await EffectPackageTransfer.WriteArchiveAsync(share, contents);
        var imported = await EffectPackageTransfer.ReadArchiveAsync(share, EffectPackageProfiles.V2);
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0")); var compiled = await compiler.CompileAsync(EffectPackageSources.Read(imported));
        Assert.False(compiled.Succeeded); Assert.Empty(compiled.PeImage); Assert.Contains(compiled.Diagnostics, diagnostic => diagnostic.IsError && diagnostic.Path == "src/PackEffect.cs" && diagnostic.Line == 2 && diagnostic.Column > 0);
    }
}
