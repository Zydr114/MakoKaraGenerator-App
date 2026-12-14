using System.Globalization;
using System.Text;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Lyrics.Export;
using MakoKaraGenerator.Core.Lyrics.Import;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Core.Tests.Lyrics;

public sealed class KasugaRubyImporterTests
{
    private static LyricsImportResult Import(string source, string name = "song.txt") =>
        LyricsImporterRegistry.CreateDefault().Import(
            new MemoryStream(Encoding.UTF8.GetBytes(source)),
            new LyricsImportContext { FileName = name, MediaDurationUs = 60_000_000 });

    [Fact]
    public void 春日向标准样例解析正文时间注音片段时间及行尾并无损往返()
    {
        const string source = """
            {君|[00:10:00]き[00:10:30]み}[00:10:60]
            {今日|[00:12:00]きょ[00:12:40]う}[00:13:00]
            {大人|[00:14:00]お[00:14:30]と[00:14:60]な}[00:15:00]
            """;

        LyricsImportResult result = Import(source, "kasuga.txt");

        Assert.Equal(KasugaRubyImporter.IdValue, result.Report.ImporterId);
        Assert.Equal(3, result.Document.Lines.Length);

        LyricLine line0 = result.Document.Lines[0];
        Assert.Equal("君", line0.Text);
        Assert.Equal(TimeRange.Create(10_000_000, 10_600_000), line0.Time);
        LyricToken token0 = Assert.Single(line0.Tokens);
        Assert.Equal(TimeRange.Create(10_000_000, 10_600_000), token0.Time);
        RubyAnnotation ruby0 = Assert.Single(line0.RubyAnnotations);
        Assert.Equal(token0.Id, ruby0.BaseTokenId);
        Assert.Equal("きみ", ruby0.Text);
        Assert.Equal(2, ruby0.Segments.Length);
        Assert.Equal("き", ruby0.Segments[0].Text);
        Assert.Equal(TimeRange.Create(10_000_000, 10_300_000), ruby0.Segments[0].Time);
        Assert.Equal("み", ruby0.Segments[1].Text);
        Assert.Equal(TimeRange.Create(10_300_000, 10_600_000), ruby0.Segments[1].Time);

        LyricLine line1 = result.Document.Lines[1];
        Assert.Equal("今日", line1.Text);
        Assert.Equal(TimeRange.Create(12_000_000, 13_000_000), line1.Time);
        RubyAnnotation ruby1 = Assert.Single(line1.RubyAnnotations);
        Assert.Equal("きょう", ruby1.Text);
        Assert.Equal(TimeRange.Create(12_000_000, 12_400_000), ruby1.Segments[0].Time);
        Assert.Equal(TimeRange.Create(12_400_000, 13_000_000), ruby1.Segments[1].Time);

        LyricLine line2 = result.Document.Lines[2];
        Assert.Equal("大人", line2.Text);
        Assert.Equal(TimeRange.Create(14_000_000, 15_000_000), line2.Time);
        RubyAnnotation ruby2 = Assert.Single(line2.RubyAnnotations);
        Assert.Equal("おとな", ruby2.Text);
        Assert.Equal(3, ruby2.Segments.Length);
        Assert.Equal(TimeRange.Create(14_000_000, 14_300_000), ruby2.Segments[0].Time);
        Assert.Equal(TimeRange.Create(14_300_000, 14_600_000), ruby2.Segments[1].Time);
        Assert.Equal(TimeRange.Create(14_600_000, 15_000_000), ruby2.Segments[2].Time);

        // 工程验证零错误、零重叠
        Project project = new() { Name = "kasuga", Lyrics = result.Document };
        Assert.DoesNotContain(ProjectValidator.Validate(project, ValidationContext.Import).Issues, issue => issue.Severity == Diagnostics.IssueSeverity.Error);

        // 导出应严格还原标准春日向格式（无双行首时间戳）
        using MemoryStream output = new();
        new KasugaRubyExporter().Export(result.Document, output, LyricsExportOptions.Default with { NewLine = "\n" });
        string exported = Encoding.UTF8.GetString(output.ToArray());
        Assert.Equal(source.ReplaceLineEndings("\n") + "\n", exported);
    }

    [Fact]
    public void 春日向混合普通假名停顿空白与标点均保持精准时间边界()
    {
        const string source = "[00:09:00]あ[00:09:50]し{浜|[00:10:00]は[00:10:40]ま}[00:10:80] {辺|[00:11:20]べ}[00:11:60]\n"
            + "「{君|[00:12:00]き[00:12:30]み}」[00:12:60]\n";

        LyricsImportResult result = Import(source, "mixed.txt");
        Assert.Equal(KasugaRubyImporter.IdValue, result.Report.ImporterId);

        LyricLine line0 = result.Document.Lines[0];
        Assert.Equal("あし浜 辺", line0.Text);
        Assert.Equal(TimeRange.Create(9_000_000, 11_600_000), line0.Time);
        Assert.Equal(5, line0.Tokens.Length);
        Assert.Equal(TimeRange.Create(9_000_000, 9_500_000), line0.Tokens[0].Time);   // あ
        Assert.Equal(TimeRange.Create(9_500_000, 10_000_000), line0.Tokens[1].Time);  // し
        Assert.Equal(TimeRange.Create(10_000_000, 10_800_000), line0.Tokens[2].Time); // 浜
        Assert.Null(line0.Tokens[3].Time);                                             // " "（停顿空白未计时）
        Assert.Equal(TimeRange.Create(11_200_000, 11_600_000), line0.Tokens[4].Time); // 辺

        LyricLine line1 = result.Document.Lines[1];
        Assert.Equal("「君」", line1.Text);
        Assert.Equal(TimeRange.Create(12_000_000, 12_600_000), line1.Time);
        Assert.Null(line1.Tokens[0].Time);                                             // 「
        Assert.Equal(TimeRange.Create(12_000_000, 12_600_000), line1.Tokens[1].Time); // 君
        Assert.Null(line1.Tokens[2].Time);                                             // 」

        using MemoryStream output = new();
        new KasugaRubyExporter().Export(result.Document, output, LyricsExportOptions.Default with { NewLine = "\n" });
        Assert.Contains("[00:09:00]あ[00:09:50]し{浜|[00:10:00]は[00:10:40]ま}[00:10:80] {辺|[00:11:20]べ}[00:11:60]",
            Encoding.UTF8.GetString(output.ToArray()), StringComparison.Ordinal);
    }

    [Fact]
    public void 春日向正文侧含内嵌时间标签时剥离正文时间并保留读音时间()
    {
        const string source = "{for[00:00:20]ever|[00:00:10]フォー[00:00:20]エ[00:00:30]ヴァー}[00:00:40]\n";

        LyricsImportResult result = Import(source, "forever.txt");
        LyricLine line = Assert.Single(result.Document.Lines);

        Assert.Equal("forever", line.Text);
        Assert.Equal(TimeRange.Create(100_000, 400_000), line.Time);
        LyricToken token = Assert.Single(line.Tokens);
        Assert.Equal("forever", token.Text);
        Assert.Equal(TimeRange.Create(100_000, 400_000), token.Time);

        RubyAnnotation ruby = Assert.Single(line.RubyAnnotations);
        Assert.Equal("フォーエヴァー", ruby.Text);
        Assert.Equal(3, ruby.Segments.Length);
        Assert.Equal(TimeRange.Create(100_000, 200_000), ruby.Segments[0].Time);
        Assert.Equal(TimeRange.Create(200_000, 300_000), ruby.Segments[1].Time);
        Assert.Equal(TimeRange.Create(300_000, 400_000), ruby.Segments[2].Time);
    }

    [Fact]
    public void 春日向忽略正文侧不同步拆分时间并以Ruby分段包络作为父Token真值()
    {
        const string source = "{未[00:10:50]来|[00:10:00]み[00:10:25]ら[00:10:75]い}[00:11:00]\n";

        LyricsImportResult result = Import(source, "mirai.txt");
        LyricLine line = Assert.Single(result.Document.Lines);

        Assert.Equal("未来", line.Text);
        LyricToken token = Assert.Single(line.Tokens);
        Assert.Equal("未来", token.Text);
        Assert.Equal(TimeRange.Create(10_000_000, 11_000_000), token.Time);

        RubyAnnotation ruby = Assert.Single(line.RubyAnnotations);
        Assert.Equal(token.Id, ruby.BaseTokenId);
        Assert.Equal("みらい", ruby.Text);
        Assert.Equal(3, ruby.Segments.Length);
        Assert.Equal(TimeRange.Create(10_000_000, 10_250_000), ruby.Segments[0].Time);
        Assert.Equal(TimeRange.Create(10_250_000, 10_750_000), ruby.Segments[1].Time);
        Assert.Equal(TimeRange.Create(10_750_000, 11_000_000), ruby.Segments[2].Time);
    }

    [Fact]
    public void 春日向纯注音未打轴文本保留注音且标记为未定时()
    {
        const string source = "ずっと{知|し}り{得|え}ないことは{良|い}いこと\n";

        LyricsImportResult result = Import(source, "untimed.txt");

        Assert.Equal(KasugaRubyImporter.IdValue, result.Report.ImporterId);
        LyricLine line = Assert.Single(result.Document.Lines);
        Assert.Equal("ずっと知り得ないことは良いこと", line.Text);
        Assert.Null(line.Time);
        Assert.Equal(TimingStatus.Missing, line.TimingStatus);
        Assert.All(line.Tokens, token => Assert.Null(token.Time));
        Assert.Equal(3, line.RubyAnnotations.Length);
        Assert.Equal("し", line.RubyAnnotations[0].Text);
        Assert.Equal("え", line.RubyAnnotations[1].Text);
        Assert.Equal("い", line.RubyAnnotations[2].Text);
    }

    [Fact]
    public void 春日向靠后出现注音块的大文件仍可被自动识别()
    {
        StringBuilder sb = new();
        for (int i = 0; i < 160; i++)
            sb.Append(CultureInfo.InvariantCulture, $"[00:{i / 60:00}:{i % 60:00}]あいうえおかきくけこさしすせそたちつてと\n");
        sb.Append("{君|[03:00:00]き[03:00:30]み}[03:00:60]\n");

        LyricsImportResult result = Import(sb.ToString(), "long-kasuga.txt");
        Assert.Equal(KasugaRubyImporter.IdValue, result.Report.ImporterId);
        Assert.Equal("きみ", Assert.Single(result.Document.Lines[^1].RubyAnnotations).Text);
    }

    [Theory]
    [InlineData("japanese-karaoke-20s.kasuga.txt", 6, true)]
    [InlineData("kasuga-advanced-sample.txt", 6, true)]
    [InlineData("kasuga-untimed-sample.txt", 6, false)]
    public void 仓库自带春日向示例文件均可自动识别且通过工程校验(string fileName, int expectedLines, bool expectTimed)
    {
        string path = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "example", fileName));
        Assert.True(File.Exists(path), $"找不到示例文件: {path}");
        using FileStream stream = File.OpenRead(path);
        LyricsImportResult result = LyricsImporterRegistry.CreateDefault().Import(
            stream, new LyricsImportContext { FileName = fileName, MediaDurationUs = 20_000_000 });

        Assert.Equal(KasugaRubyImporter.IdValue, result.Report.ImporterId);
        Assert.Equal(expectedLines, result.Document.Lines.Length);
        Assert.True(result.Document.Lines.Sum(l => l.RubyAnnotations.Length) > 0);
        if (expectTimed)
            Assert.All(result.Document.Lines, line => Assert.NotNull(line.Time));
        else
            Assert.All(result.Document.Lines, line => Assert.Null(line.Time));

        Project project = new() { Name = fileName, Lyrics = result.Document };
        Assert.DoesNotContain(ProjectValidator.Validate(project, ValidationContext.Import).Issues, issue => issue.Severity == Diagnostics.IssueSeverity.Error);
    }
}
