using System.Runtime.CompilerServices;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class GlyphHelpersGuideTests
{
    [Fact]
    public async Task 作者指南的时钟与分段示例通过纯度检查()
    {
        var source = File.ReadAllText(Guide()).ReplaceLineEndings("\n")
            .Split("```csharp\n", StringSplitOptions.None)[^1].Split("```", StringSplitOptions.None)[0];
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var result = await compiler.CompileAsync([new("src/Bounce.cs", source)], ["Bounce"]);
        Assert.True(result.Succeeded, string.Join('\n', result.Diagnostics));
        Assert.Empty(result.Diagnostics);
    }

    private static string Guide([CallerFilePath] string file = "") =>
        Path.Combine(Path.GetDirectoryName(file)!, "../../../docs/style-reference/guide-glyph-helpers.md");
}
