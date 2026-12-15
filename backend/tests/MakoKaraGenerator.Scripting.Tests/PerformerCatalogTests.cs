using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Projection;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class PerformerCatalogTests
{
    private static readonly PerformerId A = new("a");
    private static readonly PerformerId B = new("b");
    private static readonly PerformerId Missing = new("removed");
    private static readonly ColorRgba Coral = new(1, 64 / 255d, 32 / 255d, 128 / 255d);
    private static readonly ColorRgba Blue = new(0, 128 / 255d, 1, 1);
    private static readonly ImmutableArray<PerformerDefinition> Performers =
        [PerformerDefinition.Create("a", "甲", new(255, 64, 32, 128)),
         PerformerDefinition.Create("b", "乙", new(0, 128, 255, 255))];

    [Fact]
    public void 原有构造签名仍可构造无演唱者目录()
    {
        var (branch, line, token) = LegacySources();
        ContentCatalog content = new([branch], [line], [token], []);

        AssertInitializedEmpty(content.Performers);
        AssertInitializedEmpty(branch.PerformerIds);
        AssertInitializedEmpty(branch.PerformerColors);
        AssertInitializedEmpty(line.PerformerIds);
        AssertInitializedEmpty(line.PerformerColors);
        AssertInitializedEmpty(token.PerformerIds);
        AssertInitializedEmpty(token.PerformerColors);
        Assert.False(branch.HasPerformers || branch.IsChorus || branch.HasExplicitPerformers);
        Assert.False(line.HasPerformers || line.IsChorus || line.HasExplicitPerformers);
        Assert.False(token.HasPerformers || token.IsChorus || token.HasExplicitPerformers);
    }

    [Fact]
    public void 演唱者身份使用原始Ordinal值且默认无效()
    {
        Assert.Equal(" a ", new PerformerId(" a ").Value);
        Assert.Equal("a", A.ToString());
        Assert.True(A.IsValid);
        Assert.NotEqual(A, new PerformerId("A"));
        Assert.False(default(PerformerId).IsValid);
        Assert.Throws<ArgumentException>(() => new PerformerId(" "));
    }

    [Fact]
    public void 目录拒绝重复演唱者身份()
    {
        var first = new SourcePerformer(A, "甲", Coral, 0);
        Assert.Throws<ArgumentException>(() => new ContentCatalog([], [], [], [], [first, first with { SourceOrder = 1 }]));
    }

    [Fact]
    public void 目录要求演唱者源序号匹配表中的零基位置()
    {
        Assert.Throws<ArgumentException>(() => new ContentCatalog([], [], [], [],
            [new(A, "甲", Coral, 1), new(B, "乙", Blue, 0)]));
    }

    [Theory]
    [InlineData("")]
    [InlineData("  ")]
    public void 空名与空白名称在构造目录输入时即被拒绝(string name)
    {
        Assert.Throws<ArgumentException>(() => new SourcePerformer(A, name, Coral, 0));
        var performer = new SourcePerformer(A, "甲", Coral, 0);
        Assert.Throws<ArgumentException>(() => performer with { Name = name });
    }

    [Theory]
    [InlineData("branch")]
    [InlineData("line")]
    [InlineData("token")]
    public void 目录各层均拒绝未声明重复或配色不符的引用(string layer)
    {
        void Reject(ImmutableArray<PerformerId> ids, ImmutableArray<ColorRgba> colors)
        {
            var (branch, line, token) = LegacySources();
            switch (layer)
            {
                case "branch":
                    branch = branch with { PerformerIds = ids, PerformerColors = colors };
                    break;
                case "line":
                    line = line with { PerformerIds = ids, PerformerColors = colors };
                    break;
                case "token":
                    token = token with { PerformerIds = ids, PerformerColors = colors };
                    break;
            }

            Assert.Throws<ArgumentException>(() =>
                new ContentCatalog([branch], [line], [token], [], [new(A, "甲", Coral, 0), new(B, "乙", Blue, 1)]));
        }

        Reject([Missing], [Coral]);
        Reject([A, A], [Coral, Coral]);
        Reject([A], []);
        Reject([A, B], [Blue, Coral]);
    }

    [Fact]
    public void 投影解析三态继承保留标注顺序并跳过失效身份()
    {
        var content = ProjectedCatalog();

        Assert.Equal<SourcePerformer>([new SourcePerformer(A, "甲", Coral, 0), new SourcePerformer(B, "乙", Blue, 1)], content.Performers);
        Assert.Same(content.Performers[0], content.GetPerformer(A));
        Assert.True(content.TryGetPerformer(B, out var performer));
        Assert.Same(content.Performers[1], performer);
        Assert.False(content.TryGetPerformer(Missing, out performer));
        Assert.Null(performer);
        Assert.Throws<KeyNotFoundException>(() => content.GetPerformer(Missing));

        var branch = content.GetBranch(new("primary"));
        Assert.Equal<PerformerId>([A], content.GetPerformerIds(branch.Id));
        Assert.Equal<ColorRgba>([Coral], content.GetPerformerColors(branch.Id));
        Assert.True(branch.HasExplicitPerformers);
        Assert.True(branch.HasPerformers);
        Assert.False(branch.IsChorus);
        Assert.False(content.GetBranch(new("unmarked")).HasExplicitPerformers);
        Assert.True(content.GetBranch(new("blocked")).HasExplicitPerformers);
        Assert.Empty(content.GetPerformerIds(new BranchId("unmarked")));
        Assert.Empty(content.GetPerformerIds(new BranchId("blocked")));

        CheckLine("inherited", [A], [Coral], false);
        CheckLine("chorus", [A, B], [Coral, Blue], true);
        CheckLine("chorus-copy", [A, B], [Coral, Blue], true);
        CheckLine("reversed", [B, A], [Blue, Coral], true);
        CheckLine("blocked-line", [], [], true);
        CheckLine("stale-line", [], [], true);
        CheckLine("unmarked-line", [], [], false);
        CheckLine("blocked-branch-line", [], [], false);

        CheckToken("inherited-0", [A], [Coral], false);
        CheckToken("chorus-0", [A, B], [Coral, Blue], false);
        CheckToken("chorus-1", [], [], true);
        CheckToken("chorus-2", [A, B], [Coral, Blue], true);
        CheckToken("chorus-3", [B], [Blue], true);
        CheckToken("chorus-4", [], [], true);
        CheckToken("chorus-copy-0", [A, B], [Coral, Blue], false);
        CheckToken("reversed-0", [B, A], [Blue, Coral], false);
        CheckToken("blocked-line-0", [], [], false);
        CheckToken("blocked-line-1", [A, B], [Coral, Blue], true);
        CheckToken("stale-line-0", [], [], false);
        CheckToken("unmarked-line-0", [], [], false);
        CheckToken("blocked-branch-line-0", [], [], false);

        void CheckLine(string value, PerformerId[] ids, ColorRgba[] colors, bool isExplicit)
        {
            var line = content.GetLine(new(value));
            Assert.Equal(ids, content.GetPerformerIds(line.Id));
            Assert.Equal(colors, content.GetPerformerColors(line.Id));
            Assert.Equal(isExplicit, line.HasExplicitPerformers);
            Assert.Equal(ids.Length > 0, line.HasPerformers);
            Assert.Equal(ids.Length > 1, line.IsChorus);
        }

        void CheckToken(string value, PerformerId[] ids, ColorRgba[] colors, bool isExplicit)
        {
            var token = content.GetToken(new(value));
            Assert.Equal(ids, content.GetPerformerIds(token.Id));
            Assert.Equal(colors, content.GetPerformerColors(token.Id));
            Assert.Equal(isExplicit, token.HasExplicitPerformers);
            Assert.Equal(ids.Length > 0, token.HasPerformers);
            Assert.Equal(ids.Length > 1, token.IsChorus);
        }
    }

    [Fact]
    public void 反向查询按源顺序返回目标且交接比较有序身份()
    {
        var content = ProjectedCatalog();
        Assert.Equal(["inherited", "chorus", "chorus-copy", "reversed"],
            content.FindLinesByPerformer(A).Select(id => id.Value));
        Assert.Equal(["chorus", "chorus-copy", "reversed"],
            content.FindLinesByPerformer(B).Select(id => id.Value));
        Assert.Equal(["inherited-0", "chorus-0", "chorus-2", "chorus-copy-0", "reversed-0", "blocked-line-1"],
            content.FindTokensByPerformer(A).Select(id => id.Value));
        Assert.Equal(["chorus-0", "chorus-2", "chorus-3", "chorus-copy-0", "reversed-0", "blocked-line-1"],
            content.FindTokensByPerformer(B).Select(id => id.Value));
        Assert.Empty(content.FindLinesByPerformer(Missing));
        Assert.Empty(content.FindTokensByPerformer(Missing));

        Assert.True(content.HasPerformer(new LineId("chorus"), B));
        Assert.False(content.HasPerformer(new LineId("blocked-line"), A));
        Assert.False(content.HasPerformer(new LineId("unknown"), A));
        Assert.True(content.HasPerformer(new TokenId("chorus-2"), B));
        Assert.False(content.HasPerformer(new TokenId("chorus-1"), A));
        Assert.False(content.HasPerformer(new TokenId("unknown"), A));
        Assert.True(content.SamePerformers(new LineId("chorus"), new("chorus-copy")));
        Assert.True(content.SamePerformers(new LineId("blocked-line"), new("stale-line")));
        Assert.False(content.SamePerformers(new LineId("chorus"), new("reversed")));
        Assert.False(content.SamePerformers(new LineId("chorus"), new("inherited")));
        Assert.True(content.SamePerformers(new TokenId("chorus-0"), new("chorus-2")));
        Assert.True(content.SamePerformers(new TokenId("chorus-1"), new("stale-line-0")));
        Assert.False(content.SamePerformers(new TokenId("chorus-0"), new("reversed-0")));
        Assert.False(content.SamePerformers(new TokenId("chorus-0"), new("chorus-3")));
        Assert.Throws<KeyNotFoundException>(() => content.SamePerformers(new LineId("unknown"), new("chorus")));
        Assert.Throws<KeyNotFoundException>(() => content.SamePerformers(new TokenId("chorus-0"), new("unknown")));
    }

    [Fact]
    public void 同色演唱者仍以各自身份参与查询和交接比较()
    {
        var (branch, line, token) = LegacySources();
        var first = token with { PerformerIds = [A], PerformerColors = [Coral] };
        var second = token with { Id = new("next"), SourceOrder = 1, PerformerIds = [B], PerformerColors = [Coral] };
        var content = new ContentCatalog([branch], [line with { TokenIds = [first.Id, second.Id] }], [first, second], [],
            [new(A, "甲", Coral, 0), new(B, "乙", Coral, 1)]);

        Assert.False(content.SamePerformers(first.Id, second.Id));
        Assert.True(content.HasPerformer(first.Id, A));
        Assert.False(content.HasPerformer(first.Id, B));
        Assert.Equal(second.Id, Assert.Single(content.FindTokensByPerformer(B)));
    }

    [Fact]
    public void 内联前奏继承目标行配色和顺序并进入反向索引()
    {
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create()) with { Performers = Performers };
        var branch = snapshot.Lyrics.Branches[0];
        var line = branch.Lines[0] with
        {
            PerformerIds = ["b", "a"],
            Tokens = branch.Lines[0].Tokens.SetItem(0, branch.Lines[0].Tokens[0] with { PerformerIds = [] }),
        };
        branch = branch with { PerformerIds = ["a"], Lines = branch.Lines.SetItem(0, line) };
        snapshot = snapshot with { Lyrics = snapshot.Lyrics with { Branches = snapshot.Lyrics.Branches.SetItem(0, branch) } };

        var content = ContentProjection.Create(snapshot);
        var target = content.GetLine(new("first"));
        Assert.Equal<PerformerId>([B, A], target.PerformerIds);
        Assert.Equal<ColorRgba>([Blue, Coral], target.PerformerColors);
        var synthetic = target.TokenIds.TakeWhile(id => id.Value.StartsWith("__mako_leadin__/cue-first/", StringComparison.Ordinal)).ToArray();
        Assert.NotEmpty(synthetic);
        Assert.Equal(synthetic.Length + 2, target.TokenIds.Length);
        Assert.Empty(content.GetPerformerIds(new TokenId("first-a")));
        Assert.Equal(synthetic.Append(new TokenId("first-b")), content.FindTokensByPerformer(B));
        foreach (var id in synthetic)
        {
            var token = content.GetToken(id);
            Assert.Equal(target.Id, token.LineId);
            Assert.Equal<PerformerId>(target.PerformerIds, token.PerformerIds);
            Assert.Equal<ColorRgba>(target.PerformerColors, token.PerformerColors);
            Assert.False(token.HasExplicitPerformers);
            Assert.True(token.HasPerformers);
            Assert.True(token.IsChorus);
        }
    }

    private static (SourceBranch Branch, SourceLine Line, SourceToken Token) LegacySources()
    {
        SourceBranch branch = new(new("branch"), "主", "Primary", 0, [new("line")]);
        SourceLine line = new(new("line"), branch.Id, "甲", null, SourceTimingStatus.Missing, 0, [new("token")], []);
        return (branch, line, new(new("token"), branch.Id, line.Id, "甲", null, SourceTimingStatus.Missing, 0));
    }

    private static ContentCatalog ProjectedCatalog()
    {
        var primary = LyricBranch.Create("primary", "主", LyricBranchRole.Primary,
            [Line("inherited", null, null),
             Line("chorus", ["a", "removed", "b"], null, [], ["a", "b"], ["removed", "b"], ["removed"]),
             Line("chorus-copy", ["a", "b"], null),
             Line("reversed", ["b", "a"], null),
             Line("blocked-line", [], null, ["a", "b"]),
             Line("stale-line", ["removed"], null)]) with { PerformerIds = ["a", "removed"] };
        var unmarked = LyricBranch.Create("unmarked", "副", LyricBranchRole.Custom, [Line("unmarked-line", null, null)]);
        var blocked = LyricBranch.Create("blocked", "取消", LyricBranchRole.Custom, [Line("blocked-branch-line", null, null)])
            with { PerformerIds = [] };
        return ContentProjection.Create(new()
        {
            Name = "演唱者三态",
            Performers = Performers,
            Lyrics = new() { PrimaryBranchId = primary.Id, Branches = [primary, unmarked, blocked] },
        });

        static LyricLine Line(string id, ImmutableArray<string>? ids, ImmutableArray<string>? first,
            params ImmutableArray<string>?[] rest) =>
            LyricLine.Create(id, new string('甲', rest.Length + 1), tokens: [.. rest.Prepend(first).Select((tokenIds, index) =>
                LyricToken.Create($"{id}-{index}", "甲") with { PerformerIds = tokenIds })]) with { PerformerIds = ids };
    }

    private static void AssertInitializedEmpty<T>(ImmutableArray<T> values)
    {
        Assert.False(values.IsDefault);
        Assert.Empty(values);
    }
}
