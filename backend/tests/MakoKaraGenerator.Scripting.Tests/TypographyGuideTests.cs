using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class TypographyGuideTests
{
    [Fact]
    public async Task 排版指南示例补齐摘要后可严格编译并装载到歌词行()
    {
        string document = File.ReadAllText(Guide()).ReplaceLineEndings("\n");
        string Block(string language) => document.Split("```" + language + "\n", StringSplitOptions.None)[1]
            .Split("```", StringSplitOptions.None)[0];
        var manifest = JsonNode.Parse(Block("json"))!;
        byte[] code = Encoding.UTF8.GetBytes(Block("csharp"));
        manifest["files"]![0]!["sha256"] = Convert.ToHexStringLower(SHA256.HashData(code));
        var definition = EffectPackageDefinition.Read(EffectPackageContents.CreateSupported(
            Encoding.UTF8.GetBytes(manifest.ToJsonString()), [new("src/Accent.cs", code)]));
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var package = await CompiledEffectPackage.CompileAsync(definition, compiler);
        Assert.Empty(package.Artifact.Diagnostics);
        Assert.True(package.Artifact.Succeeded);
        var instance = package.CreateEffect("accent", new("demo"), new EffectBinding.Lines([new("line")]), 0);
        Assert.Equal("Accent", instance.EntryType);
    }

    private static string Guide([CallerFilePath] string file = "") =>
        Path.Combine(Path.GetDirectoryName(file)!, "../../../docs/style-reference/guide-token-typography.md");
}
