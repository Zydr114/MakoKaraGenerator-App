using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V2SdkContractTests
{
    [Fact]
    public void 准备结果允许自定义只读记录且帧不公开旧状态句柄()
    {
        PreparedEffect data = new TestPrepared([1, 2, 3]);
        Assert.Equal(3, Assert.IsType<TestPrepared>(data).Ordinals.Length);
        Assert.Same(PreparedEffect.Empty, PreparedEffect.Empty);
        Assert.DoesNotContain(typeof(TextFrame).GetProperties(), property =>
            property.PropertyType.FullName is "MakoKaraGenerator.Scripting.FrameContext"
                or "MakoKaraGenerator.Scripting.ProjectContext"
                or "MakoKaraGenerator.Scripting.FrameWriter"
                or "MakoKaraGenerator.Scripting.VisualWriter"
                or "MakoKaraGenerator.Scripting.TimelineHistory"
                or "MakoKaraGenerator.Scripting.GeometryQueries"
                or "MakoKaraGenerator.Scripting.DiagnosticReporter"
            || property.Name is "History" or "LastSimulationBoundaryUs" or "State" or "Diagnostics");
        foreach (string removed in new[]
        {
            "MakoKaraGenerator.Scripting.IKaraokeEffect",
            "MakoKaraGenerator.Scripting.EffectBase",
            "MakoKaraGenerator.Scripting.FrameContext",
            "MakoKaraGenerator.Scripting.ProjectContext",
            "MakoKaraGenerator.Scripting.EffectInitializationContext",
            "MakoKaraGenerator.Scripting.TimelineHistory",
            "MakoKaraGenerator.Scripting.GeometryQueries",
            "MakoKaraGenerator.Scripting.DiagnosticReporter",
            "MakoKaraGenerator.Scripting.FrameWriter",
            "MakoKaraGenerator.Scripting.TransformWriter",
            "MakoKaraGenerator.Scripting.StyleWriter",
            "MakoKaraGenerator.Scripting.ImageEffectWriter",
            "MakoKaraGenerator.Scripting.MaterialWriter",
            "MakoKaraGenerator.Scripting.VisualWriter",
            "MakoKaraGenerator.Scripting.OverlayWriter",
            "MakoKaraGenerator.Scripting.BurstWriter",
            "MakoKaraGenerator.Scripting.BurstDescriptor",
            "MakoKaraGenerator.Scripting.BurstIntent",
            "MakoKaraGenerator.Scripting.CursorEmitterDescriptor",
            "MakoKaraGenerator.Scripting.EmitterBinding",
            "MakoKaraGenerator.Scripting.ParticleSimulationBudget",
            "MakoKaraGenerator.Scripting.ParticleId",
            "MakoKaraGenerator.Scripting.ParticleSample",
            "MakoKaraGenerator.Scripting.VisualSimulationStep",
            "MakoKaraGenerator.Scripting.VisualContext",
            "MakoKaraGenerator.Scripting.VisualStateContext",
            "MakoKaraGenerator.Scripting.VisualFrameContext",
            "MakoKaraGenerator.Scripting.EmissionFrameContext",
            "MakoKaraGenerator.Scripting.EmissionSchedule",
            "MakoKaraGenerator.Scripting.EmitterWriter",
            "MakoKaraGenerator.Scripting.StateContext",
            "MakoKaraGenerator.Scripting.AnchorMap",
            "MakoKaraGenerator.Scripting.CursorEndpoint",
            "MakoKaraGenerator.Scripting.Pivot",
            "MakoKaraGenerator.Scripting.CursorTrackFilter",
            "MakoKaraGenerator.Scripting.ImageOnlyPolicy",
            "MakoKaraGenerator.Scripting.V2.FrameWriter",
            "MakoKaraGenerator.Scripting.V2.VisualWriter",
        })
            Assert.Null(typeof(TextOutput).Assembly.GetType(removed));
        Assert.All(typeof(DeclareContext).GetProperties(), property => Assert.Null(property.SetMethod));
        Assert.All(typeof(TextLineLoad).GetProperties(), property => Assert.Null(property.SetMethod));
    }

    [Fact]
    public void 能力名单一定义与Core清单集合一致且帧输出句柄只由宿主创建和完成()
    {
        Assert.Equal(CapabilityNames.All.Length, CapabilityNames.All.Distinct(StringComparer.Ordinal).Count());
        Assert.True(Core.Effects.EffectPackageProfiles.SupportedV2Capabilities.SetEquals(CapabilityNames.All),
            $"Core 与 SDK 能力名不一致：{string.Join(", ", Core.Effects.EffectPackageProfiles.SupportedV2Capabilities.Order(StringComparer.Ordinal))} / {string.Join(", ", CapabilityNames.All.Order(StringComparer.Ordinal))}");
        Assert.Empty(typeof(TextOutput).GetConstructors()); Assert.Empty(typeof(TextFrame).GetConstructors()); Assert.Empty(typeof(DeclareContext).GetConstructors());
        Assert.Null(typeof(TextOutput).GetMethod("Complete")); Assert.Null(typeof(TextOutput).GetMethod("Invalidate"));
    }

    [Fact]
    public void 源筛选拒绝空列表重复和无效身份()
    {
        Assert.Throws<ArgumentException>(() => new SourceFilter.Tokens([]));
        Assert.Throws<ArgumentException>(() => new SourceFilter.Tokens([new("a"), new("a")]));
        Assert.Throws<ArgumentException>(() => new SourceFilter.Tokens([default]));
        Assert.Throws<ArgumentException>(() => new SourceFilter.Lines(default));
        Assert.Throws<ArgumentException>(() => new SourceFilter.Lines([new("first"), new("first")]));
        Assert.Throws<ArgumentException>(() => new SourceFilter.Branch(default));
        Assert.Throws<ArgumentException>(() => new SourceSubscription.Branch(default));
    }

    [Fact]
    public void 真实事件按类型范围和原文索引且重复装载不增加occurrence序号()
    {
        var first = Start("first", "branch-a", "line-a", 100, 0);
        var second = Start("second", "branch-b", "line-b", 200, 1);
        var third = Start("third", "branch-a", "line-a", 300, 0);
        TimelineEvent[] raw = [third, second, first, first.WithReplayReason(ReplayReason.Seek), new TokenCompleted(first.Source, first.SourceOrder, ReplayReason.Initial)];
        var index = new TimelineIndex(raw);
        var all = new TimelineSelector(TimelineEventKind.TokenStarted, sourceText: "repeat");
        var branch = new TimelineSelector(TimelineEventKind.TokenStarted, new TimelineScope.Branch(new("branch-a")), "repeat");
        Assert.Equal(4, index.Events.Length);
        Assert.Equal(3, index.Count(all)); Assert.Equal(2, index.Count(branch));
        Assert.Equal(1, index.Ordinal(all, first.OccurrenceId));
        Assert.Equal(2, index.Ordinal(all, second.OccurrenceId));
        Assert.Equal(3, index.Ordinal(all, third.OccurrenceId));
        Assert.Equal(2, index.Ordinal(branch, third.OccurrenceId));
        Assert.Null(index.Ordinal(branch, second.OccurrenceId));
        Assert.Equal(first.EventId, index.Nth(all, 0)!.EventId);
        Assert.Equal(third.EventId, index.Nth(all, 2)!.EventId);
        Assert.Null(index.Nth(all, 3));
        Assert.Equal(0, index.Count(new(TimelineEventKind.BindingEntered)));
        Assert.Equal(0, index.Count(new(TimelineEventKind.TokenStarted, sourceText: "Repeat")));
    }

    [Fact]
    public void 事件边界前后一微秒及乱序查询都使用相同半开结果()
    {
        var start = Start("first", "branch-a", "line-a", 100, 0);
        var completed = new TokenCompleted(start.Source, start.SourceOrder, ReplayReason.Initial);
        var next = Start("next", "branch-a", "line-a", completed.TimeUs, 0);
        var index = new TimelineIndex([next, start, completed]);
        var selector = new TimelineSelector(TimelineEventKind.TokenStarted);
        long[] queries = [100, 99, 101, 100, 199, 200, 201, 99];
        int[] counts = [1, 0, 1, 1, 1, 2, 2, 0];
        Assert.Equal(counts, queries.Select(time => index.Count(selector, time)));
        Assert.Null(index.Last(selector, 99));
        Assert.Equal(start.EventId, index.Last(selector, 100)!.EventId);
        Assert.Equal(start.EventId, index.Next(selector, 99)!.EventId);
        Assert.Equal(next.EventId, index.Next(selector, 100)!.EventId);
        Assert.Null(index.Next(selector, 200));
        Assert.Equal(1, index.Count(selector, new TimeRange(100, 200)));
        Assert.Equal([start.EventId], index.GetRange(selector, new(100, 200)).Select(item => item.EventId));
        Assert.Equal(completed.EventId, index.Events[1].EventId);
        Assert.Equal(next.EventId, index.Events[2].EventId);
    }

    [Fact]
    public void 文字帧保留缺时间与有符号局部时间并独立表达退场()
    {
        var frame = Frame();
        var token = Assert.Single(frame.Presentations.TokensInBinding);
        Assert.Equal(ProgressSource.Missing, token.Performance.ProgressSource);
        Assert.Null(token.Performance.Progress); Assert.Null(token.Performance.ElapsedUs);
        var source = frame.Source;
        var oldFrame = LegacyFrame();
        var line = Assert.Single(oldFrame.Presentations.LinesInBinding);
        var replica = new TextFrame(source, oldFrame, [new(line, TextLinePhase.ExitReplica, 900, 100, 1)]);
        Assert.Equal(TextLinePhase.ExitReplica, Assert.Single(replica.LineLoads).Phase);
        Assert.Equal(line.BindingId, replica.LineLoads[0].Line.BindingId);
        Assert.Equal(1, replica.LineLoads[0].ExitProgress);
        Assert.Throws<ArgumentException>(() => new TextLineLoad(line, TextLinePhase.ExitReplica, 900, 3_000_001, 1));
        Assert.Throws<ArgumentException>(() => new TextLineLoad(line, TextLinePhase.ExitReplica, 900, 0, 0));
        var sample = new PerformanceSample(new(100, 200), 100, -1, 0, false, false, ProgressSource.Token);
        Assert.Equal(-1, sample.ElapsedUs);
    }

    [Fact]
    public void 输出按调用顺序记录且完成后快照不随句柄失效改变()
    {
        var frame = Frame(); var target = frame.Geometry[0].WithRuby;
        var output = new TextOutput(in frame, ["token.affine", "token.opacity", "style.fill", "style.stroke", "style.shadow", "style.glow"]);
        var a = Affine2.Translation(4, 5); var b = Affine2.ScaleAt(2, default);
        output.AppendTransform(target, a); output.AppendTransform(target, b);
        output.MultiplyOpacity(target, .5);
        output.SetFill(target, TextState.Sung, MaterialValue.Solid(new(1, 0, 0, 1)));
        output.SetStrokes(target, TextState.Both); output.SetShadow(target, TextState.Both, new(new(0, 0, 0, 1))); output.SetGlow(target, TextState.Both, null);
        var snapshot = output.Complete();
        Assert.Equal(10, snapshot.Writes.Length);
        var first = Assert.IsType<TextWrite.Transform>(snapshot.Writes[0]);
        var second = Assert.IsType<TextWrite.Transform>(snapshot.Writes[1]);
        Assert.Equal(new Point2(10, 12), second.LocalMatrix.Compose(first.LocalMatrix).Map(new(1, 1)));
        Assert.Equal(.5, Assert.IsType<TextWrite.Opacity>(snapshot.Writes[2]).Factor);
        var strokes = Assert.IsType<TextWrite.Strokes>(snapshot.Writes[4]); Assert.Empty(strokes.Layers); Assert.Equal(TextState.Unsung, strokes.State);
        Assert.Equal(TextState.Sung, Assert.IsType<TextWrite.Strokes>(snapshot.Writes[5]).State);
        output.Invalidate(); Assert.Equal(10, snapshot.Writes.Length);
        Assert.Equal("InvalidOutputStage", Assert.Throws<EffectOutputException>(() => output.AppendTransform(target, Affine2.Identity)).Code);
        Assert.Equal("InvalidOutputStage", Assert.Throws<EffectOutputException>(() => output.Complete()).Code);
    }

    [Fact]
    public void 复用描边快照仍隔离可变参数并逐态输出()
    {
        var frame = Frame();
        var target = frame.Geometry[0].WithRuby;
        var output = new TextOutput(in frame, ["style.stroke"]);
        var first = new StrokeValue(2, MaterialValue.Solid(ColorRgba.White));
        StrokeValue[] buffer = [first];
        output.SetStrokes(target, TextState.Unsung, buffer);
        output.SetStrokes(target, TextState.Sung, first);
        buffer[0] = new StrokeValue(4, MaterialValue.Solid(ColorRgba.White));
        output.SetStrokes(target, TextState.Both, buffer);
        output.SetStrokes(target, TextState.Sung);
        var layers = output.Complete().Writes.Cast<TextWrite.Strokes>().Select(write => write.Layers).ToArray();
        Assert.Equal(5, layers.Length);
        Assert.Same(first, Assert.Single(layers[0]));
        Assert.True(layers[0] == layers[1]);
        Assert.Same(buffer[0], Assert.Single(layers[2]));
        Assert.True(layers[2] == layers[3]);
        Assert.Empty(layers[4]);
    }

    [Fact]
    public void 两态写入逐态展开且描边层数材质位置与扫字能力受检()
    {
        var frame = Frame(); var target = frame.Geometry[0].WithRuby;
        ImmutableArray<string> capabilities = ["style.fill", "style.stroke", "style.shadow", "style.glow", "style.wipe"];
        var output = new TextOutput(in frame, capabilities);
        var solid = MaterialValue.Solid(new(0, 0, 1, 1));
        output.SetFill(target, TextState.Both, solid); output.SetGlow(target, TextState.Unsung, null);
        output.SetStrokes(target, TextState.Sung, new StrokeValue(2, solid), new StrokeValue(4, solid));
        var wipe = new WipeValue(.5, new(new(1, 1, 1, 1))); output.SetWipe(target, wipe);
        var writes = output.Complete().Writes;
        Assert.Equal([TextState.Unsung, TextState.Sung], writes.Take(2).Select(write => Assert.IsType<TextWrite.Fill>(write).State));
        Assert.Equal(TextState.Unsung, Assert.IsType<TextWrite.Glow>(writes[2]).State);
        var strokes = Assert.IsType<TextWrite.Strokes>(writes[3]); Assert.Equal(TextState.Sung, strokes.State); Assert.Equal(2, strokes.Layers.Length);
        Assert.Same(wipe, Assert.IsType<TextWrite.Wipe>(writes[4]).Value);
        Assert.Equal(5, writes.Length);

        // 至多 4 层；外层包材质同样必须来自本实例。
        var layers = Enumerable.Repeat(new StrokeValue(1, solid), 5).ToArray();
        Assert.Equal("InvalidStrokeLayers", Assert.Throws<EffectOutputException>(() => new TextOutput(in frame, capabilities).SetStrokes(target, TextState.Both, layers)).Code);
        var package = MaterialValue.PackageExport(new ResourceCatalog("p", "sha256:" + new string('a', 64), ["ink"], [], []).GetMaterial("ink"), ParameterValues.Empty);
        Assert.Equal("InvalidMaterialResource", Assert.Throws<EffectOutputException>(() =>
            new TextOutput(in frame, capabilities).SetStrokes(target, TextState.Unsung, new StrokeValue(1, solid), new StrokeValue(2, package))).Code);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => new TextOutput(in frame, ["style.fill"]).SetWipe(target, wipe)).Code);
        Assert.Throws<ArgumentOutOfRangeException>(() => new TextOutput(in frame, capabilities).SetFill(target, (TextState)7, solid));
    }

    [Fact]
    public void 输出拒绝无能力越界非法浮点不可逆与不可独立连字()
    {
        var frame = Frame(); var target = frame.Geometry[0].WithRuby;
        var noCapability = new TextOutput(in frame, []);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => noCapability.AppendTransform(target, Affine2.Identity)).Code);
        var output = new TextOutput(in frame, ["token.affine", "token.opacity", "line.affine"]);
        Assert.Equal("TargetOutsideBinding", Assert.Throws<EffectOutputException>(() => output.AppendTransform(new TokenFamilyTarget(new("other"), target.BindingId), Affine2.Identity)).Code);
        Assert.Equal("InvalidTransform", Assert.Throws<EffectOutputException>(() => output.AppendTransform(target, default)).Code);
        Assert.Equal("InvalidTransform", Assert.Throws<EffectOutputException>(() => output.AppendTransform(target, new(1e-100, 0, 0, 1e-100, 0, 0))).Code);
        Assert.Equal("InvalidTransform", Assert.Throws<EffectOutputException>(() => output.AppendTransform(target, new(1, 0, 0, 1, double.MaxValue, 0))).Code);
        Assert.Equal("InvalidStyleOpacity", Assert.Throws<EffectOutputException>(() => output.MultiplyOpacity(target, double.NaN)).Code);
        Assert.Equal("InvalidStyleOpacity", Assert.Throws<EffectOutputException>(() => output.MultiplyOpacity(target, 1.1)).Code);
        var shared = Frame(false); var sharedOutput = new TextOutput(in shared, ["token.affine"]);
        Assert.Equal("UnsupportedGlyphPartition", Assert.Throws<EffectOutputException>(() => sharedOutput.AppendTransform(shared.Geometry[0].WithRuby, Affine2.Translation(1, 0))).Code);
        var sharedStyles = new TextOutput(in shared, ["token.opacity", "style.fill", "style.stroke", "style.shadow", "style.glow"]);
        foreach (var sharedTarget in new TextTarget[] { shared.Geometry[0].WithRuby, shared.Geometry[0].BaseOnly })
        {
            Assert.Equal("UnsupportedGlyphPartition", Assert.Throws<EffectOutputException>(() => sharedStyles.MultiplyOpacity(sharedTarget, .5)).Code);
            Assert.Equal("UnsupportedGlyphPartition", Assert.Throws<EffectOutputException>(() => sharedStyles.SetFill(sharedTarget, TextState.Sung, MaterialValue.Solid(new(1, 0, 0, 1)))).Code);
            Assert.Equal("UnsupportedGlyphPartition", Assert.Throws<EffectOutputException>(() => sharedStyles.SetStrokes(sharedTarget, TextState.Both)).Code);
            Assert.Equal("UnsupportedGlyphPartition", Assert.Throws<EffectOutputException>(() => sharedStyles.SetShadow(sharedTarget, TextState.Both, null)).Code);
            Assert.Equal("UnsupportedGlyphPartition", Assert.Throws<EffectOutputException>(() => sharedStyles.SetGlow(sharedTarget, TextState.Both, null)).Code);
        }
        Assert.Equal("UnsupportedGlyphPartition", Assert.Throws<EffectOutputException>(() => sharedStyles.Complete()).Code);
    }

    [Fact]
    public void 全局组几何不授写权且无后端支持的属性目标明确拒绝()
    {
        var frame = Frame(); var group = frame.GroupGeometry[0].Target;
        var output = new TextOutput(in frame, ["group.affine", "group.opacity", "style.fill", "line.affine"]);
        Assert.Equal("TargetOutsideBinding", Assert.Throws<EffectOutputException>(() => output.AppendTransform(group, Affine2.Identity)).Code);
        var scoped = new TextOutput(in frame, ["group.affine", "group.opacity", "style.fill", "line.affine"], [group]);
        scoped.AppendTransform(group, Affine2.Identity); scoped.MultiplyOpacity(group, .5);
        Assert.Equal("PropertyTargetUnsupported", Assert.Throws<EffectOutputException>(() => scoped.SetFill(group, TextState.Sung, MaterialValue.Solid(new(1, 1, 1, 1)))).Code);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => output.MultiplyOpacity(frame.LineLoads[0].Target, .5)).Code);
        Assert.Equal("PropertyTargetUnsupported", Assert.Throws<EffectOutputException>(() => scoped.Complete()).Code);
        var valid = new TextOutput(in frame, ["group.affine", "group.opacity"], [group]);
        valid.AppendTransform(group, Affine2.Identity); valid.MultiplyOpacity(group, .5);
        Assert.Equal(2, valid.Complete().Writes.Length);
    }

    [Fact]
    public void 基础字和字簇输出保留不同强类型目标且不能伪造单元序号()
    {
        var legacy = LegacyFrame(); var token = legacy.Geometry[0];
        var clusterGeometry = token.BaseGeometry with { DrawUnits = [new("unit-0")] };
        TextClusterTarget cluster = new(token.WithRuby.TokenId, token.WithRuby.BindingId, new("unit-0"), 0);
        token = token with { Clusters = [new(cluster, [token.WithRuby.TokenId], 0, 1, clusterGeometry)] };
        legacy = legacy with { Geometry = [token] };
        var source = Frame().Source; var frame = new TextFrame(source, legacy);
        var output = new TextOutput(in frame, ["token.affine", "cluster.affine"]);
        output.AppendTransform(token.BaseOnly, Affine2.Translation(2, 3));
        output.AppendTransform(cluster, Affine2.Translation(4, 5));
        var forged = new TextClusterTarget(cluster.TokenId, cluster.BindingId, cluster.DrawUnitId, 1);
        Assert.Equal("TargetOutsideBinding", Assert.Throws<EffectOutputException>(() => output.AppendTransform(forged, Affine2.Identity)).Code);
        var snapshot = output.Complete();
        Assert.IsType<TextTarget.Base>(snapshot.Writes[0].Target); Assert.IsType<TextTarget.Cluster>(snapshot.Writes[1].Target);
        Assert.Equal(cluster, Assert.Single(frame.Clusters).Target);

        var opacity = new TextOutput(in frame, [CapabilityNames.ClusterOpacity, CapabilityNames.LineOpacity]);
        Assert.Equal("TargetOutsideBinding", Assert.Throws<EffectOutputException>(() => opacity.MultiplyOpacity(forged, 1)).Code);
        Assert.Equal("InvalidStyleOpacity", Assert.Throws<EffectOutputException>(() => opacity.MultiplyOpacity(cluster, double.PositiveInfinity)).Code);
        opacity.MultiplyOpacity(cluster, .5);
        opacity.MultiplyOpacity(frame.LineLoads[0].Target, .25);
        Assert.Equal([.5, .25], opacity.Complete().Writes.Cast<TextWrite.Opacity>().Select(item => item.Factor));
        var limited = new TextFrame(source, legacy with { Binding = new EffectBinding.Tokens([cluster.TokenId]) });
        var scoped = new TextOutput(in limited, [CapabilityNames.LineOpacity]);
        Assert.Equal("TargetOutsideBinding", Assert.Throws<EffectOutputException>(() => scoped.MultiplyOpacity(frame.LineLoads[0].Target, 0)).Code);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => scoped.MultiplyOpacity(cluster, 0)).Code);
    }

    [Fact]
    public void 静态排版按属性合并且越界与非法输入使整个结果失效()
    {
        var token = new SourceToken(new("token"), new("branch"), new("line"), "喜欢", null, SourceTimingStatus.Missing, 0);
        var context = new TypographyContext([token], ParameterValues.Empty, 10);
        var output = new TypographyOutput(context);
        output.Set(token.Id, "First", 72);
        output.Set(token.Id, "Second");
        output.Set(token.Id, fontSizePx: 96);
        Assert.Equal(new TokenTypography("Second", 96), Assert.Single(output.Complete()).Value);
        Assert.Equal("InvalidOutputStage", Assert.Throws<EffectOutputException>(() => output.Set(token.Id, "Third")).Code);
        foreach (Action<TypographyOutput> invalid in new Action<TypographyOutput>[]
        {
            o => o.Set(new("other"), "Test"), o => o.Set(token.Id), o => o.Set(token.Id, "  "),
            o => o.Set(token.Id, new string('x', 257)), o => o.Set(token.Id, "a\0b"),
            o => o.Set(token.Id, fontSizePx: 0), o => o.Set(token.Id, fontSizePx: float.NaN),
            o => o.Set(token.Id, fontSizePx: float.PositiveInfinity),
        })
        {
            var failed = new TypographyOutput(context);
            failed.Set(token.Id, "Initial");
            var error = Assert.Throws<EffectOutputException>(() => invalid(failed));
            Assert.Same(error, Assert.Throws<EffectOutputException>(() => failed.Complete()));
        }
    }

    [Fact]
    public void 字簇外观按真实字簇授权并复用逐目标材质预算()
    {
        var inputs = LegacyFrame();
        var token = inputs.Geometry[0];
        var unit = new DrawUnitId("unit-0");
        TextClusterTarget target = new(token.WithRuby.TokenId, token.WithRuby.BindingId, unit, 0);
        var material = MaterialValue.Solid(ColorRgba.White);
        TextFrame Make(bool independent = true, bool hasFont = true)
        {
            var geometry = token.BaseGeometry with { DrawUnits = [unit], CanTransformIndependently = independent };
            TextClusterGeometrySample cluster = new(target, [target.TokenId], 0, 1, geometry)
            {
                Typography = hasFont ? new ClusterTypography("A", "A", 72, 400, false, false) : null,
            };
            return new(Frame().Source, inputs with { Geometry = [token with { Clusters = [cluster] }] });
        }

        var frame = Make();
        TextOutput Writer(TextFrame value) => new(value, [CapabilityNames.ClusterStyle]);
        var output = Writer(frame);
        output.SetClusterFill(target, TextState.Both, material);
        output.SetClusterStrokes(target, TextState.Sung);
        var writes = output.Complete().Writes;
        Assert.Equal(3, writes.Length);
        Assert.Equal(TextState.Unsung, Assert.IsType<TextWrite.Fill>(writes[0]).State);
        Assert.Equal(TextState.Sung, Assert.IsType<TextWrite.Fill>(writes[1]).State);
        Assert.Empty(Assert.IsType<TextWrite.Strokes>(writes[2]).Layers);
        Assert.All(writes, write => Assert.Equal(target, Assert.IsType<TextTarget.Cluster>(write.Target).Value));
        var old = new TextOutput(frame, [CapabilityNames.StyleFill, CapabilityNames.ClusterFont]);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => old.SetClusterFill(target, TextState.Sung, material)).Code);
        Assert.Equal("PropertyTargetUnsupported", Assert.Throws<EffectOutputException>(() =>
            new TextOutput(frame, [CapabilityNames.StyleFill, CapabilityNames.ClusterStyle]).SetFill(target, TextState.Sung, material)).Code);
        foreach (var invalid in new[] { Make(independent: false), Make(hasFont: false) })
        {
            var failed = Writer(invalid);
            var error = Assert.Throws<EffectOutputException>(() => failed.SetClusterStrokes(target, TextState.Sung));
            Assert.Same(error, Assert.Throws<EffectOutputException>(() => failed.Complete()));
        }
        var budget = Writer(frame);
        for (int i = 0; i < GraphBindingBudget.MaximumMaterialWritesPerTarget; i++)
            budget.SetClusterFill(target, TextState.Sung, material);
        Assert.Equal("GraphOutputBudgetExceeded", Assert.Throws<EffectOutputException>(() =>
            budget.SetClusterStrokes(target, TextState.Unsung)).Code);
    }

    [Fact]
    public void 字体读写独立授权且动态写入仅接受绑定内真实独立底字()
    {
        var inputs = LegacyFrame();
        var token = inputs.Geometry[0];
        var unit = new DrawUnitId("unit-0");
        TextClusterTarget target = new(token.WithRuby.TokenId, token.WithRuby.BindingId, unit, 0);
        var style = new ClusterTypography("Requested", "Resolved", 72, 400, false, true);
        TextFrame Make(bool read = true, bool independent = true, bool hasFont = true, bool ruby = false)
        {
            var geometry = token.BaseGeometry with { DrawUnits = [unit], CanTransformIndependently = independent };
            var id = ruby ? new TextClusterTarget(target.TokenId, target.BindingId, unit, 0, new RubyId("ruby")) : target;
            TextClusterGeometrySample cluster = new(id, [target.TokenId], 0, 1, geometry) { Typography = hasFont ? style : null };
            var source = Frame().Source;
            var context = new DeclareContext(source.Content, source.Scene, source.Parameters, source.Audio, source.Resources, source.Seed,
                source.Timeline, source.CanvasSize, source.InstanceId) { GrantedCapabilities = read ? [CapabilityNames.TypographyRead] : [] };
            return new(context, inputs with { Geometry = [token with { Clusters = [cluster.WithGeometry(geometry)] }] });
        }
        var frame = Make();
        Assert.Same(style, frame.GetTypography(target));
        var forged = new TextClusterTarget(target.TokenId, target.BindingId, unit, 1);
        Assert.Null(frame.GetTypography(forged));
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => Make(false).GetTypography(target)).Code);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() =>
            new TextOutput(frame, [CapabilityNames.ClusterOpacity]).SetFontFamily(target, "A")).Code);
        var output = new TextOutput(frame, [CapabilityNames.ClusterFont]);
        output.SetFontFamily(target, "B");
        output.SetFontFamily(target, "C");
        Assert.Equal("C", Assert.IsType<TextWrite.FontFamily>(Assert.Single(output.Complete().Writes)).FamilyName);
        Assert.Same(style, frame.GetTypography(target));
        foreach (var invalid in new[] { Make(independent: false), Make(hasFont: false), Make(ruby: true) })
            Assert.Throws<EffectOutputException>(() =>
                new TextOutput(invalid, [CapabilityNames.ClusterFont]).SetFontFamily(invalid.Clusters[0].Target, "A"));
        var failed = new TextOutput(frame, [CapabilityNames.ClusterFont]);
        Assert.Equal("TargetOutsideBinding", Assert.Throws<EffectOutputException>(() => failed.SetFontFamily(forged, "A")).Code);
        Assert.Throws<EffectOutputException>(() => failed.Complete());
        frame.GeometryIndex.Invalidate();
        Assert.Equal("InvalidTextGeometryStage", Assert.Throws<EffectOutputException>(() => frame.GetTypography(target)).Code);
    }

    [Fact]
    public void 工程成片时长作为固定输入公开且只接受正值或未知()
    {
        var legacy = LegacyFrame();
        ContentCatalog content = new([], [], [], []); SceneCatalog scene = new(content, [], [], [], []);
        DeclareContext Source(long? duration) => new(content, scene, ParameterValues.Empty,
            AudioFeatures.NotAnalyzed, ResourceCatalog.Empty, 42, TimelineIndex.Empty, new(1920, 1080), new("test"), projectDurationUs: duration);
        Assert.Null(Frame().ProjectDurationUs); Assert.Null(new TextFrame(Source(null), legacy).Source.ProjectDurationUs);
        var known = new TextFrame(Source(180_000_000), legacy);
        Assert.Equal(180_000_000, known.Source.ProjectDurationUs); Assert.Equal(180_000_000, known.ProjectDurationUs);
        foreach (long invalid in new long[] { 0, -1, long.MinValue })
            Assert.Equal("projectDurationUs", Assert.Throws<ArgumentOutOfRangeException>(() => Source(invalid)).ParamName);
    }

    private sealed record TestPrepared(ImmutableArray<int> Ordinals) : PreparedEffect;

    private static TokenStarted Start(string token, string branch, string line, long startUs, int branchOrder)
        => new(new(new(token), new(branch), new(line), "repeat", new(startUs, startUs + 100), SourceTimingStatus.Confirmed, 0),
            new(branchOrder, 0, 0), ReplayReason.Initial);

    private static TextFrame Frame(bool independent = true)
    {
        var legacy = LegacyFrame(independent);
        ContentCatalog content = new([], [], [], []); SceneCatalog scene = new(content, [], [], [], []);
        var source = new DeclareContext(content, scene, ParameterValues.Empty,
            AudioFeatures.NotAnalyzed, ResourceCatalog.Empty, 42, TimelineIndex.Empty, new(1920, 1080), new("test"));
        return new(source, legacy);
    }

    private static TextFrameHostInputs LegacyFrame(bool independent = true)
    {
        var family = new TokenFamilyTarget(new("token"), new("binding")); var basic = new BaseTokenTarget(family.TokenId, family.BindingId);
        var line = new FrameLine(new("line"), new("branch"), family.BindingId, new("node"), new("group"), new("program"), null, null, DisplayPhase.Performing, 1);
        var geometry = new GeometrySample { AdvanceBounds = new(0, 0, 10, 10), Baseline = new(0, 8), BaseWorldMatrix = Affine2.Identity,
            CanTransformIndependently = independent, DiagnosticCode = independent ? null : "UnsupportedGlyphPartition" };
        return new(1000, BaselineStyles.Empty,
            new() { LinesInBinding = [line], TokensInBinding = [new() { TokenId = family.TokenId, BranchId = line.BranchId,
                LineId = line.LineId, BindingId = family.BindingId, SourceText = "x", WithRuby = family, BaseOnly = basic,
                Performance = new(null, null, null, null, false, false, ProgressSource.Missing) }] },
            [new() { BranchId = line.BranchId, LineId = line.LineId, WithRuby = family, BaseOnly = basic, BaseGeometry = geometry, FamilyGeometry = geometry }],
            [new() { BranchId = line.BranchId, Target = line.Target, BaseGeometry = geometry, ProgressPath = new(0, 10, 8, 5) }],
            [],
            [new() { Target = new(new("group")), ReferenceBounds = new(0, 0, 100, 100), BaseWorldMatrix = Affine2.Identity, WorldPivot = default }],
            new EffectBinding.Project(), OutputMode.Opaque);
    }
}
