using System.Runtime.CompilerServices;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class GlyphHelpersGuideTests
{
    [Theory]
    [InlineData("glyph-helpers", "Bounce")]
    [InlineData("cluster-style", "ClusterPaint")]
    [InlineData("custom-glyphs", "PaintKana")]
    public async Task 作者指南的完整示例通过纯度检查(string guide, string entry)
    {
        var source = File.ReadAllText(Guide(guide)).ReplaceLineEndings("\n")
            .Split("```csharp\n", StringSplitOptions.None)[^1].Split("```", StringSplitOptions.None)[0];
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var result = await compiler.CompileAsync([new($"src/{entry}.cs", source)], [entry]);
        Assert.True(result.Succeeded, string.Join('\n', result.Diagnostics));
        Assert.Empty(result.Diagnostics);
    }

    private static string Guide(string guide, [CallerFilePath] string file = "") =>
        Path.Combine(Path.GetDirectoryName(file)!, $"../../../docs/style-reference/guide-{guide}.md");
}
