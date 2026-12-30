using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V2TextGeometryIndexTests
{
    [Fact]
    public void 同一采样共享排序但不共享退场时钟或绑定范围()
    {
        var (source, inputs, loads) = Sample();
        var frame = new TextFrame(source, inputs, loads);
        var index = frame.GeometryIndex;
        var line = loads[0].Target;
        Assert.False(inputs.SharedGeometry!.IsValueCreated);
        var sourceOrder = index.ClustersInSourceOrder(line);
        Assert.True(inputs.SharedGeometry.IsValueCreated);
        Assert.Equal(["rtl", "space", "shared", "ruby", "left"], Ids(sourceOrder));
        Assert.Equal(["left", "shared", "space", "rtl", "ruby"], Ids(index.ClustersInVisualOrder(line)));
        Assert.Equal(sourceOrder, index.ClustersInSourceOrder(line));
        Assert.Equal(2, sourceOrder[2].OwnerTokens.Length);
        Assert.Equal("UnsupportedGlyphPartition", index.Get(sourceOrder[2].Target)!.DiagnosticCode);
        Assert.Null(index.GetParent(sourceOrder[2].Target));
        Assert.Null(index.GetInkBounds(sourceOrder[1].Target));
        Assert.Equal(sourceOrder[1].Geometry.AdvanceBounds, index.GetAdvanceBounds(sourceOrder[1].Target));
        Assert.Equal(sourceOrder[1].Geometry.Baseline, index.GetBaseline(sourceOrder[1].Target));
        var family = inputs.Geometry[0];
        Assert.Equal(family.FamilyGeometry, index.Get(family.WithRuby));
        Assert.Equal(family.Ruby, index.GetRuby(family.WithRuby));
        Assert.Equal(new TextTarget.Family(family.WithRuby), index.GetParent(sourceOrder[3].Target));
        Assert.Equal(new TextTarget.Base(family.BaseOnly), index.GetParent(sourceOrder[0].Target));
        Assert.Equal(new TextTarget.Line(line), index.GetParent(family.WithRuby));
        Assert.Contains(new TextTarget.Cluster(sourceOrder[3].Target), index.GetChildren(family.WithRuby));
        Assert.Contains(new TextTarget.Cluster(sourceOrder[2].Target), index.GetChildren(inputs.Geometry[1].BaseOnly));
        Assert.Equal(2, index.GetChildren(line).Length);
        Assert.Equal(100, index.GetLineLoad(line.BindingId)!.RevealTimeUs);
        Assert.Equal(900, index.GetLineLoad(loads[1].Line.BindingId)!.RevealTimeUs);

        var other = new TextFrame(source, inputs, [new(loads[0].Line, TextLinePhase.ExitReplica, 800, 100, 1, 100), loads[1]]);
        Assert.Equal(sourceOrder, other.GeometryIndex.ClustersInSourceOrder(line));
        Assert.Equal(.5, index.GetLineLoad(line.BindingId)!.ExitProgress);
        Assert.Equal(1, other.GeometryIndex.GetLineLoad(line.BindingId)!.ExitProgress);

        var scoped = new TextFrame(source, inputs with
        {
            Binding = new EffectBinding.Tokens([new("b")]),
            Geometry = [inputs.Geometry[1]],
            Presentations = new() { TokensInBinding = [inputs.Presentations.TokensInBinding[1]], LinesInBinding = [loads[0].Line] }
        }, [loads[0]]);
        Assert.Single(scoped.GeometryIndex.GetFamilies(line));
        Assert.Null(scoped.GeometryIndex.Get(family.WithRuby));
        Assert.Null(scoped.GeometryIndex.Get(sourceOrder[0].Target));
        Assert.Null(scoped.Text.GetClusterText(sourceOrder[0].Target));
        Assert.Equal("d", scoped.Text.GetClusterText(sourceOrder[4].Target));
        Assert.Null(scoped.GeometryIndex.GetLineLoad(loads[1].Line.BindingId));
        Assert.Empty(scoped.GeometryIndex.ClustersInSourceOrder(loads[1].Target));
        Assert.Equal(["shared", "left"], Ids(scoped.Text.Select().InSourceOrder()));
        Assert.Empty(scoped.Text.Select().WhereSinger(new("one")).InSourceOrder());
        Assert.Empty(scoped.GeometryIndex.GetChildren(family.BaseOnly));
        var output = new TextOutput(scoped, ["line.affine"]);
        Assert.Throws<EffectOutputException>(() => output.AppendTransform(line, Affine2.Identity));
    }

    [Fact]
    public void 选择器按演唱者阶段墨迹与独立性过滤并遵守调用生命周期()
    {
        var (source, inputs, loads) = Sample();
        var frame = new TextFrame(source, inputs, loads);
        var all = frame.Text.Select().InLoad(loads[0].Line.BindingId);
        var independent = all.WithInk().IndependentOnly();
        Assert.Equal(["left", "rtl"], Ids(independent.BaseOnly().InVisualOrder()));
        Assert.Equal(["ruby"], Ids(independent.RubyOnly().InSourceOrder()));
        Assert.Equal(["rtl", "ruby"], Ids(independent.WhereSinger(new("one")).ChorusOnly()
            .WherePhase(TextSingingPhase.Current).InSourceOrder()));
        Assert.Equal(["left"], Ids(independent.WherePhase(TextSingingPhase.Missing).InSourceOrder()));
        Assert.Empty(all.InLoad(new("not-loaded")).InVisualOrder());
        Assert.Equal(5, all.InSourceOrder().Length);
        Assert.Equal(10, frame.Clusters.Length);
        frame.GeometryIndex.Invalidate();
        Assert.Equal("InvalidTextGeometryStage", Assert.Throws<EffectOutputException>(() => all.InVisualOrder()).Code);
        Assert.Throws<EffectOutputException>(() => frame.GeometryIndex.GetLineLoad(loads[0].Line.BindingId));
    }

    [Fact]
    public void 字簇文本读取真实源范围并区分注音与整行偏移()
    {
        var (source, inputs, loads) = Sample();
        var c = source.Content;
        var first = c.Tokens[0] with { Text = "a𠮷f" };
        var second = c.Tokens[1] with { Text = "fi" };
        SourceRuby ruby = new(new("r"), first.LineId, first.Id, "しぎ", null);
        var content = new ContentCatalog(c.Branches, [c.Lines[0] with
        {
            Text = first.Text + second.Text, RubyIds = [ruby.Id],
        }], [first, second], [ruby], c.Performers);
        var context = new DeclareContext(content, new(content, [], [], [], []), ParameterValues.Empty,
            AudioFeatures.NotAnalyzed, ResourceCatalog.Empty, 0, TimelineIndex.Empty, new(640, 360), new("probe"));
        var family = inputs.Geometry[0];
        TextClusterGeometrySample Unit(int i, int start, int length)
        {
            var unit = family.Clusters[i];
            return new(unit.Target, unit.OwnerTokens, start, length, unit.Geometry);
        }
        var clusters = ImmutableArray.Create(Unit(0, 1, 2), Unit(1, 100, 1), Unit(2, 3, 3), Unit(3, 1, 2));
        var frame = new TextFrame(context, inputs with
        {
            Geometry = [family with { Clusters = clusters }], SharedGeometry = null,
        }, loads);
        Assert.Equal("𠮷", frame.Text.GetClusterText(clusters[0].Target));
        Assert.Null(frame.Text.GetClusterText(clusters[1].Target));
        Assert.Equal("ffi", frame.Text.GetClusterText(clusters[2].Target));
        Assert.Equal("ぎ", frame.Text.GetClusterText(clusters[3].Target));
        frame.Text.Invalidate();
        Assert.Throws<EffectOutputException>(() => frame.Text.GetClusterText(clusters[0].Target));
    }

    [Theory]
    [InlineData("")]
    [InlineData("private TextSelector _cached;")]
    [InlineData("private TextGeometryIndex? _cached;")]
    public async Task 编译器允许链式调用并阻止句柄逃逸(string field)
    {
        string script = $$"""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed class GeometryProbe : IPureKaraokeEffect
            {
                {{field}}
                public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;
                public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
                {
                    foreach (var load in frame.LineLoads)
                    {
                        var selected = frame.Text.Select().InLoad(load.Target.BindingId).BaseOnly().WithInk().IndependentOnly();
                        foreach (var cluster in selected.InVisualOrder())
                        {
                            _ = frame.Text.GetClusterText(cluster.Target);
                            _ = frame.GeometryIndex.GetInkBounds(cluster.Target);
                            _ = frame.GeometryIndex.GetLineLoad(cluster.Target.BindingId)?.RevealTimeUs;
                        }
                    }
                }
            }
            """;
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var result = await compiler.CompileAsync([new("src/GeometryProbe.cs", script)], ["GeometryProbe"]);
        if (field.Length == 0) Assert.True(result.Succeeded, string.Join('\n', result.Diagnostics));
        else Assert.Contains(result.Diagnostics, diagnostic => diagnostic.IsError && diagnostic.Code == "MKV2005");
    }

    private static string[] Ids(ImmutableArray<TextClusterGeometrySample> values) => [.. values.Select(v => v.Target.DrawUnitId.Value)];

    private static (DeclareContext Source, TextFrameHostInputs Inputs, ImmutableArray<TextLineLoad> Loads) Sample()
    {
        SourceToken first = new(new("a"), new("branch"), new("line"), "ab", null, SourceTimingStatus.Missing, 0)
            { PerformerIds = [new("one"), new("two")], PerformerColors = [default, default] };
        SourceToken second = new(new("b"), first.BranchId, first.LineId, "cd", null, SourceTimingStatus.Missing, 1);
        ContentCatalog content = new([new(first.BranchId, "primary", "primary", 0, [first.LineId])],
            [new(first.LineId, first.BranchId, "abcd", null, SourceTimingStatus.Missing, 0, [first.Id, second.Id], [])],
            [first, second], [], [new(new("one"), "甲", default, 0), new(new("two"), "乙", default, 1)]);
        DeclareContext source = new(content, new(content, [], [], [], []), ParameterValues.Empty, AudioFeatures.NotAnalyzed,
            ResourceCatalog.Empty, 42, TimelineIndex.Empty, new(1920, 1080), new("geometry"));
        var old = new FrameLine(first.LineId, first.BranchId, new("old"), new("node"), new("group"), new("program"),
            null, null, DisplayPhase.Retained, 1);
        var fresh = old with { BindingId = new("fresh") };
        ImmutableArray<TextLineLoad> loads = [new(old, TextLinePhase.ExitReplica, 800, 400, .5, 100),
            new(fresh, TextLinePhase.Active, null, 0, 0, 900)];
        List<FrameToken> tokens = [];
        List<TokenGeometrySample> families = [];
        foreach (var line in new[] { old, fresh })
        {
            TextClusterGeometrySample Unit(string id, int index, int x, params TokenId[] owners)
            {
                var bounds = new Rect2(x, 0, x + 10, 10);
                return new(new(owners[0], line.BindingId, new(id), index, id == "ruby" ? new RubyId("r") : null),
                    [.. owners], index, 1, new() { Baseline = new(x, 8), AdvanceBounds = bounds, InkBounds = id == "space" ? null : bounds,
                        BaseWorldMatrix = Affine2.Identity, CanTransformIndependently = owners.Length == 1,
                        DiagnosticCode = owners.Length > 1 ? "UnsupportedGlyphPartition" : null });
            }
            var shared = Unit("shared", 2, 10, first.Id, second.Id);
            var ruby = Unit("ruby", 0, 30, first.Id);
            foreach (var token in new[] { first, second })
            {
                var family = new TokenFamilyTarget(token.Id, line.BindingId);
                var basic = new BaseTokenTarget(token.Id, line.BindingId);
                tokens.Add(new() { TokenId = token.Id, BranchId = token.BranchId, LineId = token.LineId, BindingId = line.BindingId,
                    SourceText = token.Text, WithRuby = family, BaseOnly = basic, Performance = token == first
                        ? new(new(0, 2000), 2000, 1000, .5, true, false, ProgressSource.Token)
                        : new(null, null, null, null, false, false, ProgressSource.Missing) });
                families.Add(new() { BranchId = token.BranchId, LineId = token.LineId, WithRuby = family, BaseOnly = basic,
                    BaseGeometry = shared.Geometry, FamilyGeometry = shared.Geometry,
                    Clusters = token == first ? [Unit("rtl", 0, 30, first.Id), Unit("space", 1, 20, first.Id), shared, ruby]
                        : [shared, Unit("left", 3, 0, second.Id)],
                    Ruby = token == first ? [new(new("r"), ruby.Geometry)] : [] });
            }
        }
        TextFrameHostInputs inputs = new(1000, BaselineStyles.Empty,
            new() { LinesInBinding = [old, fresh], TokensInBinding = [.. tokens] }, [.. families], [], [], [],
            new EffectBinding.Project(), OutputMode.Opaque)
            { SharedGeometry = new(() => new([.. families], [], [.. tokens], default)) };
        return (source, inputs, loads);
    }
}
