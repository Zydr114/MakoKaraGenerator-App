using System.IO.Compression;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;

namespace MakoKaraGenerator.MkfxCli.Runtime;

internal static class DevKitFont
{
    internal const int Weight = 700;
    internal const string Japanese = "Resource Han Rounded J";
    internal const string Chinese = "Resource Han Rounded SC";
    private const string Resource = "MkfxCli.Assets.ResourceHanRounded-Bold.ttc.br";

    // 同一个 TTC 的五个地区字形共用一份字库，所有渲染会话只注册这一个文件。
    private static readonly Lazy<ReadOnlyMemory<byte>> Font = new(Load);
    internal static ReadOnlyMemory<byte> Bytes => Font.Value;
    private static readonly Lazy<List<string>> Names = new(() => [.. SkiaTextLayoutEngine.ReadFixedFontFamilies(Bytes)]);
    internal static IReadOnlyList<string> Families => Names.Value;

    private static ReadOnlyMemory<byte> Load()
    {
        using var compressed = typeof(DevKitFont).Assembly.GetManifestResourceStream(Resource)
            ?? throw new InvalidOperationException($"内嵌字体资源缺失：{Resource}");
        using var brotli = new BrotliStream(compressed, CompressionMode.Decompress);
        using var output = new MemoryStream();
        brotli.CopyTo(output);
        return output.ToArray();
    }

    internal static string FamilyFor(string preset) =>
        preset.StartsWith("zh", StringComparison.OrdinalIgnoreCase) ? Chinese : Japanese;

    internal static SKTypeface OpenFace(string family)
    {
        int index = Names.Value.IndexOf(family);
        if (index < 0) throw new InvalidDataException($"内嵌字库缺少 {family}。");
        using var data = SKData.CreateCopy(Bytes.Span);
        return SKTypeface.FromData(data, index) ?? throw new InvalidDataException($"无法读取内嵌字体 {family}。");
    }

    internal static LyricStyleOverride Apply(LyricStyleOverride? style, string family) =>
        (style ?? LyricStyleOverride.Empty) with
        {
            FontFamilyName = OptionalValue.Set<string?>(family),
            FontWeight = Weight,
            FallbackFamilyNames = [],
        };

    internal sealed record FontSource(string Kind, string? Warning);

    internal static FontSource ReportOptions(string? cliFont, string? fixtureFont, CliOutput output)
    {
        static bool Custom(string? value) => !string.IsNullOrWhiteSpace(value)
            && !string.Equals(value, "embedded", StringComparison.OrdinalIgnoreCase);

        List<string> ignored = [];
        if (Custom(cliFont)) ignored.Add("--font");
        if (Custom(fixtureFont)) ignored.Add("fixture.font");
        if (ignored.Count == 0) return new("embedded", null);

        string warning = $"警告：已忽略 {string.Join(" 和 ", ignored)}，DevKit 统一使用内置资源圆体（Resource Han Rounded {Weight}）。";
        output.Error(warning);
        return new("embedded", warning);
    }
}
