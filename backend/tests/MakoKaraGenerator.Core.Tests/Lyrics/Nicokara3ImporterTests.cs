using System.Text;
using MakoKaraGenerator.Core.Lyrics.Import;
using MakoKaraGenerator.Core.Lyrics.Export;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Core.Tests.Lyrics;

public sealed class Nicokara3ImporterTests
{
    private static LyricsImportResult Import(string source, string name = "song.kra") =>
        LyricsImporterRegistry.CreateDefault().Import(new MemoryStream(Encoding.UTF8.GetBytes(source)),
            new LyricsImportContext { FileName = name, MediaDurationUs = 30_000_000 });

    [Fact]
    public void N3字标签合并Ruby正文并由Ruby片段时间决定Token时间()
    {
        LyricsImportResult result = Import("""
            [00:10:00]君[00:10:50]の[00:11:00]名[00:11:50]前[00:12:00]
            @Ruby1=君,きみ,[00:10:00],[00:10:50]
            @Ruby2=名前,[00:00:00]な[00:00:50]まえ,[00:11:00],[00:12:00]
            """);

        Assert.Equal(Nicokara3Importer.IdValue, result.Report.ImporterId);
        Assert.Equal("君の名前", result.Document.Lines[0].Text);
        var line = result.Document.Lines[0];
        Assert.Equal(3, line.Tokens.Length);
        Assert.Equal("名前", line.Tokens[2].Text);
        Assert.Equal(TimeRange.Create(11_000_000, 12_000_000), line.Tokens[2].Time);
        Assert.Equal("なまえ", Assert.Single(line.RubyAnnotations, ruby => ruby.BaseTokenId == line.Tokens[2].Id).Text);
        var timedRuby = Assert.Single(line.RubyAnnotations, ruby => ruby.BaseTokenId == line.Tokens[2].Id).Segments;
        Assert.Equal(TimeRange.Create(11_000_000, 11_500_000), timedRuby[0].Time);
        Assert.Equal(TimeRange.Create(11_500_000, 12_000_000), timedRuby[1].Time);

        using MemoryStream output = new();
        new Nicokara3Exporter().Export(result.Document, output, LyricsExportOptions.Default);
        Assert.Contains("@Ruby2=名前,[00:00:00]な[00:00:50]まえ,[00:11:00],[00:12:00]", Encoding.UTF8.GetString(output.ToArray()), StringComparison.Ordinal);
        LyricsImportResult roundTrip = Import(Encoding.UTF8.GetString(output.ToArray()));
        var roundTripLine = roundTrip.Document.Lines[0];
        Assert.Equal("君の名前", roundTripLine.Text);
        Assert.Equal(TimeRange.Create(11_000_000, 12_000_000), roundTripLine.Tokens[2].Time);
        Assert.Equal(TimeRange.Create(11_000_000, 11_500_000), roundTripLine.RubyAnnotations[1].Segments[0].Time);
        Assert.Equal(TimeRange.Create(11_500_000, 12_000_000), roundTripLine.RubyAnnotations[1].Segments[1].Time);
    }

    [Fact]
    public void 方括号增强LRC识别行内边界并可导出()
    {
        const string source = "[00:10:00]君[00:10:50]の[00:11:00]名[00:11:50]前[00:12:00]\n";
        LyricsImportResult imported = Import(source, "song.lrc");
        Assert.Equal(BracketEnhancedLrcImporter.IdValue, imported.Report.ImporterId);
        Assert.Equal(new TimeRange(10_000_000, 10_500_000), imported.Document.Lines[0].Tokens[0].Time);

        using MemoryStream output = new();
        new BracketEnhancedLrcExporter().Export(imported.Document, output, LyricsExportOptions.Default);
        Assert.Contains("[00:10.50]の", Encoding.UTF8.GetString(output.ToArray()), StringComparison.Ordinal);
    }

    [Fact]
    public void 花括号注音解析并由RubyExporter导出()
    {
        LyricsImportResult imported = Import("[00:10:00]{心|こころ}\n", "song.haruta");
        Assert.Equal(HarutaRubyImporter.IdValue, imported.Report.ImporterId);
        Assert.Equal("心", imported.Document.Lines[0].Text);
        Assert.Equal("こころ", Assert.Single(imported.Document.Lines[0].RubyAnnotations).Text);

        using MemoryStream output = new();
        new HarutaRubyExporter().Export(imported.Document, output, LyricsExportOptions.Default with { Title = "测试曲" });
        Assert.Contains("{心|こころ}", Encoding.UTF8.GetString(output.ToArray()), StringComparison.Ordinal);
        LyricsImportResult roundTrip = Import(Encoding.UTF8.GetString(output.ToArray()), "song.lrc");
        Assert.Single(roundTrip.Document.Lines);
        Assert.Equal("心", roundTrip.Document.Lines[0].Text);
    }
}
