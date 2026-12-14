using System.Globalization;
using System.Text;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Lyrics.Export;
using MakoKaraGenerator.Core.Lyrics.Import;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Core.Tests.Lyrics;

public sealed class Nicokara3ImporterTests
{
    private static LyricsImportResult Import(string source, string name = "song.lrc") =>
        LyricsImporterRegistry.CreateDefault().Import(
            new MemoryStream(Encoding.UTF8.GetBytes(source)),
            new LyricsImportContext { FileName = name, MediaDurationUs = 180_000_000 });

    [Fact]
    public void N3字标签合并Ruby正文使用行尾终点并按标准格式无损往返()
    {
        const string source = """
            [00:10:00]君[00:10:50]の[00:11:00]名[00:11:50]前[00:12:00]

            @Ruby1=君,きみ,[00:10:00],[00:10:50]
            @Ruby2=名前,な[00:00:50]まえ,[00:11:00],[00:12:00]
            """;

        LyricsImportResult result = Import(source, "song.lrc");

        Assert.Equal(Nicokara3Importer.IdValue, result.Report.ImporterId);
        LyricLine line = Assert.Single(result.Document.Lines);
        Assert.Equal("君の名前", line.Text);
        Assert.Equal(TimeRange.Create(10_000_000, 12_000_000), line.Time);
        Assert.Equal(3, line.Tokens.Length);
        Assert.Equal("名前", line.Tokens[2].Text);
        Assert.Equal(TimeRange.Create(11_000_000, 12_000_000), line.Tokens[2].Time);

        RubyAnnotation nameRuby = Assert.Single(line.RubyAnnotations, ruby => ruby.BaseTokenId == line.Tokens[2].Id);
        Assert.Equal("なまえ", nameRuby.Text);
        Assert.Equal(TimeRange.Create(11_000_000, 11_500_000), nameRuby.Segments[0].Time);
        Assert.Equal(TimeRange.Create(11_500_000, 12_000_000), nameRuby.Segments[1].Time);

        Project project = new() { Name = "n3", Lyrics = result.Document };
        Assert.DoesNotContain(ProjectValidator.Validate(project, ValidationContext.Import).Issues, issue => issue.Severity == Diagnostics.IssueSeverity.Error);

        using MemoryStream output = new();
        new Nicokara3Exporter().Export(result.Document, output, LyricsExportOptions.Default with { NewLine = "\n" });
        string exported = Encoding.UTF8.GetString(output.ToArray());

        // 不应双写行首时间戳，也不应在首段相对偏移为 0 时冗余写入 [00:00:00]
        Assert.DoesNotContain("[00:10:00][00:10:00]", exported, StringComparison.Ordinal);
        Assert.Contains("[00:10:00]君[00:10:50]の[00:11:00]名前[00:12:00]", exported, StringComparison.Ordinal);
        Assert.Contains("@Ruby2=名前,な[00:00:50]まえ,[00:11:00],[00:12:00]", exported, StringComparison.Ordinal);

        LyricsImportResult roundTrip = Import(exported, "roundtrip.lrc");
        LyricLine roundTripLine = Assert.Single(roundTrip.Document.Lines);
        Assert.Equal("君の名前", roundTripLine.Text);
        Assert.Equal(TimeRange.Create(10_000_000, 12_000_000), roundTripLine.Time);
        Assert.Equal(TimeRange.Create(11_000_000, 12_000_000), roundTripLine.Tokens[2].Time);
        Assert.Equal(TimeRange.Create(11_000_000, 11_500_000), roundTripLine.RubyAnnotations[1].Segments[0].Time);
        Assert.Equal(TimeRange.Create(11_500_000, 12_000_000), roundTripLine.RubyAnnotations[1].Segments[1].Time);
    }

    [Fact]
    public void N3支持超过4KB的lrc文件末尾Ruby自动识别()
    {
        StringBuilder sb = new();
        for (int i = 0; i < 180; i++)
        {
            int sec = i;
            sb.Append(CultureInfo.InvariantCulture, $"[{sec / 60:00}:{sec % 60:00}:00]あ[{sec / 60:00}:{sec % 60:00}:50]い[{sec / 60:00}:{sec % 60:00}:90]\n");
        }
        sb.Append("[03:00:00]世[03:00:40]界[03:00:80]\n\n");
        sb.Append("@Ruby1=世界,せ[00:00:40]かい,[03:00:00],[03:00:80]\n");

        byte[] raw = Encoding.UTF8.GetBytes(sb.ToString());
        Assert.True(raw.Length > 4096);

        LyricsImportResult result = Import(sb.ToString(), "full-song.lrc");
        Assert.Equal(Nicokara3Importer.IdValue, result.Report.ImporterId);
        LyricLine lastLine = result.Document.Lines[^1];
        Assert.Equal("世界", lastLine.Text);
        RubyAnnotation ruby = Assert.Single(lastLine.RubyAnnotations);
        Assert.Equal("せかい", ruby.Text);
        Assert.Equal(TimeRange.Create(180_000_000, 180_400_000), ruby.Segments[0].Time);
        Assert.Equal(TimeRange.Create(180_400_000, 180_800_000), ruby.Segments[1].Time);
    }

    [Fact]
    public void N3支持空读音取消规则与相邻边界后定义覆盖先定义()
    {
        const string source = """
            [00:30:00]為替[00:32:00]
            [01:00:00]為替[01:02:00]
            [02:00:00]為替[02:02:00]

            @Ruby1=為替,かわせ,,[01:00:00]
            @Ruby2=為替,カワセ,[01:00:00],[02:00:00]
            @Ruby3=為替,,[02:00:00]
            """;

        LyricsImportResult result = Import(source, "spec-example.lrc");

        Assert.Equal(Nicokara3Importer.IdValue, result.Report.ImporterId);
        Assert.Equal("かわせ", Assert.Single(result.Document.Lines[0].RubyAnnotations).Text);
        Assert.Equal("カワセ", Assert.Single(result.Document.Lines[1].RubyAnnotations).Text);
        Assert.Empty(result.Document.Lines[2].RubyAnnotations);
    }

    [Fact]
    public void N3支持小数点时间标签与无行尾标签时末字承接下一行起点()
    {
        const string source = """
            [00:00.92]あ[00:01.47]し[00:02.46]た[00:03.01]浜[00:04.43]辺[00:05.67]を
            [00:06.97]さ[00:08.02]ま[00:09.00]
            @Ruby1=浜,は[00:00.94]ま
            @Ruby2=辺,べ
            """;

        LyricsImportResult result = Import(source, "dot-times.lrc");

        Assert.Equal(Nicokara3Importer.IdValue, result.Report.ImporterId);
        LyricLine line0 = result.Document.Lines[0];
        Assert.Equal(TimeRange.Create(920_000, 6_970_000), line0.Time);
        // 末字「を」应结束于下一行起点 00:06.97，绝非 10ms
        Assert.Equal(TimeRange.Create(5_670_000, 6_970_000), line0.Tokens[^1].Time);
        RubyAnnotation hama = Assert.Single(line0.RubyAnnotations, r => r.Text == "はま");
        Assert.Equal(TimeRange.Create(3_010_000, 3_950_000), hama.Segments[0].Time);
        Assert.Equal(TimeRange.Create(3_950_000, 4_430_000), hama.Segments[1].Time);
    }

    [Fact]
    public void N3支持被标点包裹的亲文字并保留偏移与元数据导出()
    {
        const string source = """
            [00:10:00]「君」[00:11:00]
            @Offset=-100
            @Ruby1=君,き[00:00:50]み,[00:10:00],[00:11:00]
            """;

        LyricsImportResult result = Import(source, "punct.lrc");
        Assert.Equal(-100_000, result.Report.OffsetUs);
        LyricLine line = Assert.Single(result.Document.Lines);
        Assert.Equal("「君」", line.Text);
        Assert.Equal(TimeRange.Create(9_900_000, 10_900_000), line.Tokens[1].Time);
        RubyAnnotation ruby = Assert.Single(line.RubyAnnotations);
        Assert.Equal(TimeRange.Create(9_900_000, 10_400_000), ruby.Segments[0].Time);
        Assert.Equal(TimeRange.Create(10_400_000, 10_900_000), ruby.Segments[1].Time);

        using MemoryStream output = new();
        LyricsExportReport report = new Nicokara3Exporter().Export(
            result.Document, output, LyricsExportOptions.Default with { Title = "测试曲", Artist = "歌手", NewLine = "\n" });
        string exported = Encoding.UTF8.GetString(output.ToArray());
        Assert.Equal(2, report.MetadataCount);
        Assert.Contains("@Title=测试曲", exported, StringComparison.Ordinal);
        Assert.Contains("@Artist=歌手", exported, StringComparison.Ordinal);
    }

    [Fact]
    public void N3忽略正文侧拆分并以Ruby分段包络作为父Token时间真值()
    {
        const string source = """
            [00:10:00]未[00:10:50]来[00:11:00]
            @Ruby1=未来,[00:00:10]み[00:00:25]ら[00:00:75]い[00:00:90],[00:10:00],[00:11:00]
            """;

        LyricsImportResult result = Import(source, "mirai-envelope.lrc");
        LyricLine line = Assert.Single(result.Document.Lines);

        Assert.Equal("未来", line.Text);
        LyricToken token = Assert.Single(line.Tokens);
        Assert.Equal("未来", token.Text);
        // 父级 Token 时间严格回算为 Ruby 分段包络 [10.10s, 10.90s]，而非正文原边界 [10.00s, 11.00s]
        Assert.Equal(TimeRange.Create(10_100_000, 10_900_000), token.Time);

        RubyAnnotation ruby = Assert.Single(line.RubyAnnotations);
        Assert.Equal(3, ruby.Segments.Length);
        Assert.Equal(TimeRange.Create(10_100_000, 10_250_000), ruby.Segments[0].Time);
        Assert.Equal(TimeRange.Create(10_250_000, 10_750_000), ruby.Segments[1].Time);
        Assert.Equal(TimeRange.Create(10_750_000, 10_900_000), ruby.Segments[2].Time);
    }

    [Fact]
    public void 方括号增强LRC识别行内边界并导出无双行首时间戳()
    {
        const string source = "[00:10:00]君[00:10:50]の[00:11:00]名[00:11:50]前[00:12:00]\n";
        LyricsImportResult imported = Import(source, "song.lrc");
        Assert.Equal(BracketEnhancedLrcImporter.IdValue, imported.Report.ImporterId);
        Assert.Equal(new TimeRange(10_000_000, 10_500_000), imported.Document.Lines[0].Tokens[0].Time);

        using MemoryStream output = new();
        new BracketEnhancedLrcExporter().Export(imported.Document, output, LyricsExportOptions.Default with { NewLine = "\n" });
        string exported = Encoding.UTF8.GetString(output.ToArray());
        Assert.DoesNotContain("[00:10.00][00:10.00]", exported, StringComparison.Ordinal);
        Assert.Contains("[00:10.00]君[00:10.50]の", exported, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("japanese-karaoke-20s.n3.lrc", 6, 18)]
    [InlineData("nicokara3-advanced-sample.lrc", 4, 9)]
    public void 仓库自带N3示例文件均可自动识别且通过工程校验(string fileName, int expectedLines, int expectedRubyCount)
    {
        string path = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "example", fileName));
        Assert.True(File.Exists(path), $"找不到示例文件: {path}");
        using FileStream stream = File.OpenRead(path);
        LyricsImportResult result = LyricsImporterRegistry.CreateDefault().Import(
            stream, new LyricsImportContext { FileName = fileName, MediaDurationUs = 20_000_000 });

        Assert.Equal(Nicokara3Importer.IdValue, result.Report.ImporterId);
        Assert.Equal(expectedLines, result.Document.Lines.Length);
        Assert.Equal(expectedRubyCount, result.Document.Lines.Sum(l => l.RubyAnnotations.Length));
        Assert.All(result.Document.Lines, line => Assert.NotNull(line.Time));

        if (fileName == "nicokara3-advanced-sample.lrc")
        {
            Assert.Contains(result.Document.Lines[0].RubyAnnotations, r => r.Text == "じかん");
            Assert.Contains(result.Document.Lines[1].RubyAnnotations, r => r.Text == "とき");
            Assert.DoesNotContain(result.Document.Lines[3].RubyAnnotations, r => r.Text is "じかん" or "とき");
        }

        Project project = new() { Name = fileName, Lyrics = result.Document };
        Assert.DoesNotContain(ProjectValidator.Validate(project, ValidationContext.Import).Issues, issue => issue.Severity == Diagnostics.IssueSeverity.Error);
    }
}
