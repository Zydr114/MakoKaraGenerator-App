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
    public void 双注音保留第一栏分段_第二栏仅补正文起点_纯罗马音不生成注音()
    {
        var result = Import("""
            【@A】{山|[0:01:25]や[0:01:50]ま>[0:01]ya[0:01:40]ma}[0:02]{川|かわ>[0:03]ka[0:03:50]wa}{へ|>[0:04]e}[0:05]
            @Ruby1=山,さん
            @Ruby2=へ,え
            """);
        var line = Assert.Single(result.Document.Lines);
        Assert.Equal("山川へ", line.Text);
        Assert.Equal<string>(["A"], line.PerformerIds!.Value);
        Assert.Equal(TimeRange.Create(1_250_000, 2_000_000), line.Tokens[0].Time);
        Assert.Equal(TimeRange.Create(3_000_000, 4_000_000), line.Tokens[1].Time);
        Assert.Equal(TimeRange.Create(4_000_000, 5_000_000), line.Tokens[2].Time);
        Assert.Equal(["やま", "かわ"], line.RubyAnnotations.Select(r => r.Text));
        Assert.Equal(line.Tokens.Take(2).Select(t => t.Id), line.RubyAnnotations.Select(r => r.BaseTokenId));
        var segments = line.RubyAnnotations[0].Segments;
        Assert.Equal(["や", "ま"], segments.Select(s => s.Text));
        Assert.Equal(TimeRange.Create(1_250_000, 1_500_000), segments[0].Time);
        Assert.Equal(TimeRange.Create(1_500_000, 2_000_000), segments[1].Time);
        Assert.All(segments, s => Assert.Equal(TimingStatus.Imported, s.TimingStatus));
        Assert.Equal(TimingStatus.Missing, Assert.Single(line.RubyAnnotations[1].Segments).TimingStatus);
        Assert.Equal("KRL 第二栏注音文本（罗马音）", Assert.Single(result.Report.DiscardedFeatures));
    }

    [Theory]
    [InlineData(TokenSplitRule.None)]
    [InlineData(TokenSplitRule.Mixed)]
    [InlineData(TokenSplitRule.PerTextElement)]
    [InlineData(TokenSplitRule.LatinWords)]
    public void 多字共用一组注音_重新分词保留完整词组和演唱者(TokenSplitRule rule)
    {
        using var input = new MemoryStream("【@甲】[0:01]ab{明日|[0:02]あ[0:02.3]し[0:02.70]た>[0:02]ashita}[0:03]cd【@乙】[0:04]天[0:05]"u8.ToArray());
        var result = LyricsImporterRegistry.CreateDefault().Import(input, new()
        {
            FileName = "demo.krl", SplitRule = rule, PreparationGuard = new(128 * 1024),
        });
        var line = Assert.Single(result.Document.Lines);
        var ruby = Assert.Single(line.RubyAnnotations);
        var token = Assert.Single(line.Tokens, t => t.Id == ruby.BaseTokenId);
        Assert.Equal("明日", token.Text);
        Assert.Equal(TimeRange.Create(2_000_000, 3_000_000), token.Time);
        Assert.Equal(TimingStatus.Imported, token.TimingStatus);
        Assert.Equal("甲", Assert.Single(token.PerformerIds!.Value));
        Assert.Equal("乙", Assert.Single(line.Tokens[^1].PerformerIds!.Value));
        Assert.Equal("あした", ruby.Text);
        Assert.Equal(["あ", "し", "た"], ruby.Segments.Select(s => s.Text));
        Assert.Equal(TimeRange.Create(2_700_000, 3_000_000), ruby.Segments[^1].Time);
    }

    [Fact]
    public void 共用同一起点的开引号不挤占正文或注音的时间()
    {
        var result = Import("【@甲】[0:01]「【@乙】{海|[0:01]う[0:01:50]み>[0:01]umi}[0:02]");
        var line = Assert.Single(result.Document.Lines);
        Assert.Equal("「海", line.Text);
        Assert.True(LyricTokenSemantics.IsUntimedNonContent(line.Tokens[0]));
        Assert.Equal("甲", Assert.Single(line.Tokens[0].PerformerIds!.Value));
        var ruby = Assert.Single(line.RubyAnnotations);
        Assert.Equal(line.Tokens[1].Id, ruby.BaseTokenId);
        Assert.Equal(TimeRange.Create(1_000_000, 2_000_000), line.Tokens[1].Time);
        Assert.Equal(TimeRange.Create(1_000_000, 1_500_000), ruby.Segments[0].Time);
        Assert.DoesNotContain(result.Report.Issues, i => i.Kind == LyricsImportIssueKind.WordTimesNotIncreasing);
    }

    [Fact]
    public void 单栏注音保留无打点读音和显式收尾_末段跟随下一行补齐的行尾()
    {
        var result = Import("""
            [0:01]{木|き}[0:02]{森|も[0:02:25]り[0:02:50]}[0:03]
            {海|[0:04]う[0:04.70]み}
            [0:06]次[0:07]
            """);
        Assert.Empty(result.Report.DiscardedFeatures);
        var first = result.Document.Lines[0].RubyAnnotations;
        Assert.Equal("き", first[0].Text);
        Assert.Null(Assert.Single(first[0].Segments).Time);
        Assert.Equal(TimeRange.Create(2_000_000, 2_250_000), first[1].Segments[0].Time);
        Assert.Equal(TimeRange.Create(2_250_000, 2_500_000), first[1].Segments[1].Time);
        var last = Assert.Single(result.Document.Lines[1].RubyAnnotations);
        Assert.Equal(TimeRange.Create(4_700_000, 6_000_000), last.Segments[^1].Time);
    }

    [Fact]
    public void 外置字典按适用时间和相对打点匹配_不跨行内标注换人或停顿()
    {
        var result = Import("""
            【@甲】[0:01]山[0:02]川[0:03]山[0:04]川[0:05]
            [0:05]山[0:06]【@乙】川[0:07]山[0:08][0:09]川[0:10]山{川|>[0:11]kawa}[0:12]
            @Ruby1=山川,やま[0:00:80]かわ,[0:01],[0:03],0:05,0:12
            @ruby=山,さん
            """);
        Assert.DoesNotContain(result.Report.Issues, i => i.Kind != LyricsImportIssueKind.DiscardedFeature);
        var first = result.Document.Lines[0];
        Assert.Equal(["山川", "山", "川"], first.Tokens.Select(t => t.Text));
        Assert.Equal(["やまかわ", "さん"], first.RubyAnnotations.Select(r => r.Text));
        var ruby = first.RubyAnnotations[0];
        Assert.Equal(first.Tokens[0].Id, ruby.BaseTokenId);
        Assert.Equal(TimeRange.Create(1_000_000, 1_800_000), ruby.Segments[0].Time);
        Assert.Equal(TimeRange.Create(1_800_000, 3_000_000), ruby.Segments[1].Time);
        var second = result.Document.Lines[1];
        Assert.Equal(6, second.Tokens.Length);
        Assert.Equal(["さん", "さん", "さん"], second.RubyAnnotations.Select(r => r.Text));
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
