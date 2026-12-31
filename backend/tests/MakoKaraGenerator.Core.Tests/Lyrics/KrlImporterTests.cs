using System.Text;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Lyrics.Import;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Core.Tests.Lyrics;

public sealed class KrlImporterTests
{
    private static LyricsImportResult Import(string content, string fileName = "sample.krl")
    {
        using MemoryStream input = new(Encoding.UTF8.GetBytes(content));
        return LyricsImporterRegistry.CreateDefault().Import(input, new() { FileName = fileName });
    }

    [Fact]
    public void 手动按词重切不会合并相邻歌手或填平停顿()
    {
        using var input = new MemoryStream("【@A】[0:01]ab【@B】cd[0:03][0:04]ef[0:05]"u8.ToArray());
        var result = LyricsImporterRegistry.CreateDefault().Import(input, new()
        {
            FileName = "demo.krl", SplitRule = TokenSplitRule.Mixed, PreparationGuard = new(128 * 1024),
        });
        var tokens = Assert.Single(result.Document.Lines).Tokens;
        Assert.Equal(["ab", "cd", "ef"], tokens.Select(t => t.Text));
        Assert.Equal(["A", "B", "B"], tokens.Select(t => Assert.Single(t.PerformerIds!.Value)));
        Assert.Equal(TimeRange.Create(1_000_000, 2_000_000), tokens[0].Time);
        Assert.Equal(TimeRange.Create(2_000_000, 3_000_000), tokens[1].Time);
        Assert.Equal(TimeRange.Create(4_000_000, 5_000_000), tokens[2].Time);
        Assert.Equal(1, result.Report.SplitLineCount);
    }

    [Fact]
    public void 工程头和分页不进入正文_角色可独立成行并在句尾切换()
    {
        var result = Import("""
            config {
              "characterProfiles": {"甲":{"displayName":"别名", "note":"\"} [0:01]【@伪】"}},
            }

            【@甲】
            【>LR】 [0:01.2]东[0:02:345]西[0:03]【@乙】
            [0:04]【>C】南[0:05]
            """, "demo.KRL");

        Assert.Equal("krl", result.Report.ImporterId);
        Assert.False(result.Report.IsFormatAmbiguous);
        Assert.Equal(0, result.Report.SkippedLineCount);
        Assert.Contains("KRL 工程配置", result.Report.DiscardedFeatures);
        Assert.Contains("KRL 分页布局", result.Report.DiscardedFeatures);
        var first = result.Document.Lines[0];
        Assert.Equal("东西", first.Text);
        Assert.Equal<string>(["甲"], first.PerformerIds!.Value);
        Assert.All(first.Tokens, t => Assert.Null(t.PerformerIds));
        Assert.Equal(TimeRange.Create(1_200_000, 3_000_000), first.Time);
        Assert.Equal(TimeRange.Create(1_200_000, 2_345_000), first.Tokens[0].Time);
        Assert.Equal(TimeRange.Create(2_345_000, 3_000_000), first.Tokens[1].Time);
        Assert.All(first.Tokens, t => Assert.Equal(TimingStatus.Imported, t.TimingStatus));
        Assert.Equal("南", result.Document.Lines[1].Text);
        Assert.Equal<string>(["乙"], result.Document.Lines[1].PerformerIds!.Value);
    }

    [Fact]
    public void 同一时段换人仍按字均分_连续时间保留停顿_合唱保序去重并跨行()
    {
        var result = Import("""
            [01:00]甲【@ B + A +B 】乙[01:01.00][01:01:50]丙[01:02]
            [01:02]丁[01:03]
            """);
        var line = result.Document.Lines[0];
        Assert.Equal("甲乙丙", line.Text);
        Assert.Null(line.PerformerIds);
        Assert.Null(line.Tokens[0].PerformerIds);
        Assert.Equal<string>(["B", "A"], line.Tokens[1].PerformerIds!.Value);
        Assert.Equal<string>(["B", "A"], line.Tokens[2].PerformerIds!.Value);
        Assert.Equal<string>(["B", "A"], result.Document.Lines[1].PerformerIds!.Value);
        Assert.Equal(TimeRange.Create(60_000_000, 60_500_000), line.Tokens[0].Time);
        Assert.Equal(TimeRange.Create(60_500_000, 61_000_000), line.Tokens[1].Time);
        Assert.Equal(TimeRange.Create(61_500_000, 62_000_000), line.Tokens[2].Time);
        Assert.Equal(2, result.Report.EstimatedTokenCount);
    }

    [Fact]
    public void 未封口只延长末字_长停顿与末行保留半秒_首字缺起点提前一百五十毫秒()
    {
        var result = Import("前[0:1]AB\n[0:3]C\n[0:9]D");
        var first = result.Document.Lines[0];
        Assert.Equal(TimeRange.Create(850_000, 3_000_000), first.Time);
        Assert.Equal(TimeRange.Create(1_000_000, 1_250_000), first.Tokens[1].Time);
        Assert.Equal(TimeRange.Create(1_250_000, 3_000_000), first.Tokens[2].Time);
        Assert.Equal(TimeRange.Create(3_000_000, 3_500_000), result.Document.Lines[1].Time);
        Assert.Equal(TimeRange.Create(9_000_000, 9_500_000), result.Document.Lines[2].Time);
        Assert.Equal(1, result.Report.DerivedLineEndCount);
        Assert.Equal(2, result.Report.FallbackLineEndCount);
        Assert.Equal(5, result.Report.EstimatedTokenCount);
    }

    [Fact]
    public void 行内注音只采主文和起点_外置字典与双注音不作为歌词()
    {
        var result = Import("""
            【@A】{山|[0:01:25]や[0:01:50]ま>山}[0:02]{川|かわ>[0:03]川}[0:04]
            @Ruby1=山,や[0:00:20]ま
            """);
        var line = Assert.Single(result.Document.Lines);
        Assert.Equal("山川", line.Text);
        Assert.Empty(line.RubyAnnotations);
        Assert.Equal(TimeRange.Create(1_250_000, 2_000_000), line.Tokens[0].Time);
        Assert.Equal(TimeRange.Create(3_000_000, 4_000_000), line.Tokens[1].Time);
        Assert.Contains("KRL 注音", result.Report.DiscardedFeatures);
    }

    [Fact]
    public void 转义与空角色保留字面文本_反斜杠成对后角色仍生效()
    {
        var result = Import(@"[0:01]\【@字面】【普通】【@】【@+】\\【@A】𠮷[0:02]");
        var line = Assert.Single(result.Document.Lines);
        Assert.Equal(@"【@字面】【普通】【@】【@+】\𠮷", line.Text);
        Assert.Null(line.Tokens[^2].PerformerIds);
        Assert.Equal<string>(["A"], line.Tokens[^1].PerformerIds!.Value);
        Assert.Equal("𠮷", line.Tokens[^1].Text);
    }

    [Fact]
    public void 配置模板没有歌词_未闭合配置不泄漏伪歌词_其它格式不改变识别()
    {
        var template = Import("config {\"song\":\"[00:01]ignored\"}\n");
        Assert.Empty(template.Document.Lines);
        Assert.Contains("KRL 工程配置", template.Report.DiscardedFeatures);
        Assert.Throws<ArgumentException>(() => Import("config {\n[00:01]伪歌词"));
        Assert.Equal("lrc.enhanced.bracket", Import("[00:01.00]字[00:02.00]", "test.lrc").Report.ImporterId);
    }
}
