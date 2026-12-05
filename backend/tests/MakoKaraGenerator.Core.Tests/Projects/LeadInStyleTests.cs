using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Core.Tests.Projects;

public sealed class LeadInStyleTests
{
    private static readonly string[] CountdownDigits = ["3", "2", "1"];

    [Fact]
    public void 内置预设定义定位留存图形及有向动画()
    {
        Assert.Same(LeadInStyleSpec.Default, LeadInStyleSpec.VolumeBars);
        var project = LeadInTests.Create();
        var program = project.LyricPresentation.Programs[0];
        Assert.Equal(4_000_000, new LeadInGenerationSettings().DurationUs);
        var cue = new LyricLeadIn { Id = "cue", TargetLineId = "first" };
        Assert.Equal(4_000_000, cue.DurationUs);
        Assert.Same(LeadInStyleSpec.Default, cue.ResolveStyle(program));
        var presets = new[]
        {
            (LeadInStyleSpec.VolumeBars, LeadInPosition.InlinePrefix, LeadInRetentionMode.StayWithLine, LeadInShapeKind.VolumeBars, 4, LeadInAnimationMode.BlinkThenStepFill, LeadInDirection.LeftToRight),
            (LeadInStyleSpec.VolumeBarsWipe, LeadInPosition.InlinePrefix, LeadInRetentionMode.StayWithLine, LeadInShapeKind.VolumeBars, 4, LeadInAnimationMode.BlinkThenWipeFill, LeadInDirection.LeftToRight),
            (LeadInStyleSpec.AboveDots, LeadInPosition.AboveStart, LeadInRetentionMode.DismissAtStart, LeadInShapeKind.Circle, 4, LeadInAnimationMode.ExtinguishFade, LeadInDirection.RightToLeft),
            (LeadInStyleSpec.AboveStars, LeadInPosition.AboveStart, LeadInRetentionMode.DismissAtStart, LeadInShapeKind.Star, 3, LeadInAnimationMode.ExtinguishSlide, LeadInDirection.RightToLeft),
            (LeadInStyleSpec.InlineCountdownText, LeadInPosition.InlinePrefix, LeadInRetentionMode.DismissAtStart, LeadInShapeKind.Text, 3, LeadInAnimationMode.ExtinguishFade, LeadInDirection.LeftToRight),
        };
        foreach (var (style, position, retention, kind, count, mode, direction) in presets)
        {
            Assert.Equal((position, retention, kind, count, mode, direction),
                (style.Placement.Position, style.Retention, style.Shape.Kind, style.Shape.Count, style.Animation.Mode, style.Animation.Direction));
            Assert.Equal(LeadInAppearanceMode.Auto, style.Appearance.Mode);
            Assert.True(style.Effects.ParticipateInTextEffects);
            Assert.False(style.Effects.SyncSingingEmphasis);
            Assert.True(LeadInEditor.TrySetProgramLeadInStyle(project, program.Id, style, out _, out var report), report.ToSummary());
        }
        Assert.Equal(CountdownDigits, LeadInStyleSpec.InlineCountdownText.Shape.MarkTexts);
    }

    [Fact]
    public void 文字内容相同的独立数组在图形样式与程序中相等且编辑保留原引用()
    {
        var style = LeadInStyleSpec.InlineCountdownText;
        var copy = style with { Shape = style.Shape with { MarkTexts = [.. style.Shape.MarkTexts.ToArray()] } };
        Assert.False(style.Shape.MarkTexts.Equals(copy.Shape.MarkTexts));
        Assert.Equal(style, copy);
        Assert.Equal(style.GetHashCode(), copy.GetHashCode());
        Assert.NotEqual(style, copy with { Shape = copy.Shape with { MarkTexts = ["1", "2", "3"] } });
        var project = LeadInTests.Create();
        var program = project.LyricPresentation.Programs[0];
        Assert.True(LeadInEditor.TrySetProgramLeadInStyle(project, program.Id, style, out project, out _));
        Assert.True(LeadInEditor.TrySetProgramLeadInStyle(project, program.Id, copy, out var unchanged, out _));
        Assert.Same(project, unchanged);
        Assert.NotEqual(program, project.LyricPresentation.Programs[0]);
    }

    [Fact]
    public void 程序与禁用条目的覆盖均校验枚举数值及形态互斥字段()
    {
        var project = LeadInTests.Create();
        var program = project.LyricPresentation.Programs[0];
        var style = LeadInStyleSpec.Default;
        LeadInStyleSpec[] invalid =
        [
            style with { Retention = (LeadInRetentionMode)99 },
            style with { Placement = new() { Position = (LeadInPosition)99 } },
            style with { Placement = new() { GapMode = (LeadInSizeMode)99 } },
            style with { Placement = new() { GapPx = 513 } },
            style with { Placement = new() { OffsetXPx = double.NegativeInfinity } },
            style with { Placement = new() { OffsetYPx = 2001 } },
            style with { Shape = new() { Kind = (LeadInShapeKind)99 } },
            style with { Shape = new() { Count = 0 } },
            style with { Shape = new() { SizeMode = (LeadInSizeMode)99 } },
            style with { Shape = new() { SizeRatio = double.NaN } },
            style with { Shape = new() { FixedSizePx = 3 } },
            style with { Shape = new() { SpacingRatio = 3 } },
            style with { Shape = new() { HeightRatio = 0 } },
            style with { Shape = new() { ColumnWidthRatio = -0.92 } },
            style with { Shape = new() { VerticalAlign = (LeadInVerticalAlign)99 } },
            style with { Shape = new() { CornerRadiusRatio = 1.5 } },
            style with { Shape = new() { SvgColorMode = (LeadInSvgColorMode)99 } },
            style with { Animation = new() { Mode = (LeadInAnimationMode)99 } },
            style with { Animation = new() { Direction = (LeadInDirection)99 } },
            style with { Animation = new() { FlashCount = 17 } },
            style with { Animation = new() { FlashDurationRatio = 5 } },
            style with { Animation = new() { FlashMinOpacity = 2 } },
            style with { Animation = new() { FlashTransitionRatio = 2 } },
            style with { Animation = new() { FeatherRatio = 1.5 } },
            style with { Animation = new() { ExtinguishTransitionRatio = 2 } },
            style with { Animation = new() { SlideAngleDeg = 361 } },
            style with { Animation = new() { SlideDistancePx = 513 } },
            style with { Animation = new() { WaitingTimeUs = 60000001 } },
            style with { Animation = new() { TimeOffsetUs = 10000001 } },
            style with { Appearance = new() { Mode = (LeadInAppearanceMode)99 } },
            style with { Appearance = new() { Opacity = float.PositiveInfinity } },
            style with { Effects = null! },
            style with { Shape = new() { Count = 17 } },
            style with { Shape = new() { MarkTexts = ["X"] } },
            style with { Shape = new() { Kind = LeadInShapeKind.Text, Count = 2, MarkTexts = ["X"] } },
            style with { Shape = new() { Kind = LeadInShapeKind.Text, Count = 1, MarkTexts = ["  "] } },
            style with { Shape = new() { Kind = LeadInShapeKind.Text, Count = 1, MarkTexts = [new string('字', 65)] } },
            style with { Shape = new() { SvgXml = "<svg/>" } },
            style with { Shape = new() { Kind = LeadInShapeKind.CustomSvg } },
            style with { Appearance = new() { Custom = SceneTextAppearance.Default } },
            style with { Appearance = new() { Mode = LeadInAppearanceMode.Custom } },
            style with { Appearance = new() { Mode = LeadInAppearanceMode.Custom, Custom = new() { Opacity = -1 } } },
        ];
        foreach (var bad in invalid)
        {
            Assert.False(LeadInEditor.TrySetProgramLeadInStyle(project, program.Id, bad, out var unchanged, out var report));
            Assert.Same(project, unchanged);
            Assert.Contains(report.Issues, issue => issue.Location!.Contains(".leadInStyle", StringComparison.Ordinal));
            var cue = new LyricLeadIn { Id = "cue", TargetLineId = "first", Enabled = false, StyleOverride = bad };
            Assert.False(LeadInEditor.TrySetLeadIn(project, program.Id, cue, out unchanged, out report));
            Assert.Same(project, unchanged);
            Assert.Contains(report.Issues, issue => issue.Location!.Contains(".styleOverride", StringComparison.Ordinal));
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 几何动画与外观各自的上下界可取(bool upper)
    {
        var project = LeadInTests.Create();
        var style = new LeadInStyleSpec
        {
            Placement = new() { GapPx = upper ? 512 : 0, OffsetXPx = upper ? 2000 : -2000, OffsetYPx = upper ? 2000 : -2000 },
            Shape = new() { Count = upper ? 16 : 1, SizeRatio = upper ? 2 : .15, FixedSizePx = upper ? 512 : 4,
                SpacingRatio = upper ? 2 : 0, HeightRatio = upper ? 6 : 1, ColumnWidthRatio = upper ? 1 : .08, CornerRadiusRatio = upper ? .5 : 0 },
            Animation = new() { FlashCount = upper ? 16 : 0, FlashDurationRatio = upper ? 4 : 0, FlashMinOpacity = upper ? 1 : 0,
                FlashTransitionRatio = upper ? 1 : 0, FeatherRatio = upper ? .5 : 0, ExtinguishTransitionRatio = upper ? 1 : 0,
                SlideAngleDeg = upper ? 360 : -360, SlideDistancePx = upper ? 512 : 0, WaitingTimeUs = upper ? 60_000_000 : 0,
                TimeOffsetUs = upper ? 10_000_000 : -10_000_000 },
            Appearance = new() { Opacity = upper ? 1 : 0 },
        };
        Assert.True(LeadInEditor.TrySetProgramLeadInStyle(project, project.LyricPresentation.Programs[0].Id, style, out _, out var report), report.ToSummary());
    }

    [Theory]
    [InlineData("<svg><script/></svg>")]
    [InlineData("<svg><foreignObject/></svg>")]
    [InlineData("<svg><image href='#x'/></svg>")]
    [InlineData("<svg><animate/></svg>")]
    [InlineData("<svg><use href='outside.svg#x'/></svg>")]
    [InlineData("<svg xml:base='outside.svg'><use href='#x'/></svg>")]
    [InlineData("<svg><circle fill='url(outside.svg)'/></svg>")]
    [InlineData("<svg><circle style='fill:url(outside.svg)'/></svg>")]
    [InlineData("<svg onload='run()'/>")]
    [InlineData("<!DOCTYPE svg><svg/>")]
    [InlineData("<?instruction data?><svg/>")]
    [InlineData("<svg xmlns='urn:other'/>")]
    [InlineData("<svg><svg/></svg>")]
    [InlineData("<svg>")]
    [InlineData("<other/>")]
    public void 自定义SVG仅允许静态本地资源(string xml)
    {
        var project = LeadInTests.Create();
        var style = LeadInStyleSpec.Default with { Shape = new() { Kind = LeadInShapeKind.CustomSvg, SvgXml = xml } };
        Assert.False(LeadInEditor.TrySetProgramLeadInStyle(project, project.LyricPresentation.Programs[0].Id, style, out _, out var report));
        Assert.Contains(report.Issues, issue => issue.Location!.EndsWith(".shape.svgXml", StringComparison.Ordinal));
    }

    [Fact]
    public void 静态SVG上限按UTF8字节而非字符计数()
    {
        var project = LeadInTests.Create();
        var xml = "<svg><!--字--></svg>";
        xml += new string(' ', LeadInShapeSpec.MaximumSvgBytes - System.Text.Encoding.UTF8.GetByteCount(xml));
        var style = LeadInStyleSpec.Default with { Shape = new() { Kind = LeadInShapeKind.CustomSvg, SvgXml = xml } };
        string programId = project.LyricPresentation.Programs[0].Id;
        Assert.True(LeadInEditor.TrySetProgramLeadInStyle(project, programId, style, out _, out var report), report.ToSummary());
        Assert.False(LeadInEditor.TrySetProgramLeadInStyle(project, programId, style with { Shape = style.Shape with { SvgXml = xml + " " } }, out _, out _));
    }
}
