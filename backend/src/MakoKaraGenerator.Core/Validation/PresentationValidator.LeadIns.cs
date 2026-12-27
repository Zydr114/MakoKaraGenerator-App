using System.Text;
using System.Xml;
using System.Text.RegularExpressions;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Core.Validation;

public static partial class PresentationValidator
{
    private static ValidationReport ValidateLeadIns(Project project, bool canBuildSchedule)
    {
        List<ProjectIssue> issues = [];
        var tree = project.LyricPresentation;
        void Error(string text, string path, DiagnosticCode code = DiagnosticCode.InvalidDisplayProgram) =>
            DiagnosticList.Add(issues, code, IssueSeverity.Error, text, "project.lyricPresentation." + path);

        HashSet<string> cueIds = [];
        foreach (var program in tree.Programs)
        {
            string path = "programs[" + program.Id + "]";
            ValidateLeadInStyle(program.LeadInStyle, path + ".leadInStyle", Error);
            var branch = project.Lyrics.Branches.FirstOrDefault(item => item.Id == program.BranchId);
            if (branch is null) continue;
            var policy = program.AnimationPolicy ?? (branch.Role == LyricBranchRole.Primary ? LyricBranchAnimationPolicy.Karaoke : LyricBranchAnimationPolicy.Static);
            HashSet<string> targetIds = [];
            List<TimeRange> ranges = [];
            foreach (var cue in program.LeadIns)
            {
                string cuePath = path + ".leadIns[" + cue.Id + "]";
                if (cue.StyleOverride is { } custom)
                    ValidateLeadInStyle(custom, cuePath + ".styleOverride", Error);
                var line = branch.Lines.FirstOrDefault(item => item.Id == cue.TargetLineId);
                if (string.IsNullOrWhiteSpace(cue.Id) || !cueIds.Add(cue.Id) || !targetIds.Add(cue.TargetLineId)
                    || line?.Time is not { IsValid: true } || cue.DurationUs <= 0 || !Enum.IsDefined(cue.Origin)
                    || branch.TimingMode != LyricBranchTimingMode.Independent || policy != LyricBranchAnimationPolicy.Karaoke)
                {
                    Error("前奏需要唯一身份、有效目标行、正时长及独立逐字显示程序。", cuePath);
                    continue;
                }
                var style = cue.ResolveStyle(program);
                if (!cue.Enabled || style?.Animation is null || style.Shape is null) continue;
                if (LeadInTiming.ActiveRange(line, cue.DurationUs, style.Animation) is not { } range
                    || range.DurationUs < style.Shape.Count)
                {
                    Error("活动区间不足以放入完整前奏步骤。", cuePath, DiagnosticCode.PresentationTimeConflict);
                    continue;
                }
                if (ranges.Any(other => Intersects(range, other)))
                    Error("同程序前奏活动区间重叠。", cuePath, DiagnosticCode.PresentationTimeConflict);
                ranges.Add(range);
            }
            if (program.LeadInGeneration is { } settings &&
                (settings.DurationUs <= 0 || settings.GapThresholdUs < 0
                || settings.ExcludedLineIds.Distinct(StringComparer.Ordinal).Count() != settings.ExcludedLineIds.Length
                || settings.ExcludedLineIds.Any(id => !branch.Lines.Any(line => line.Id == id))))
                Error("自动前奏的时长、阈值或排除项无效。", path + ".leadInGeneration");
        }
        if (canBuildSchedule && issues.Count == 0)
            foreach (var program in tree.Programs.Where(program => program.LeadIns.Any(cue => cue.Enabled)))
            {
                var branch = project.Lyrics.Branches.FirstOrDefault(branch => branch.Id == program.BranchId);
                if (branch is null) continue;
                try
                {
                    var scheduledCues = LyricDisplayScheduleBuilder.Build(branch, program, tree)
                        .Where(entry => entry.LeadIn is not null).ToDictionary(entry => entry.LeadIn!.Id, StringComparer.Ordinal);
                    foreach (var cue in program.LeadIns.Where(cue => cue.Enabled))
                    {
                        string path = $"programs[{program.Id}].leadIns[{cue.Id}]";
                        if (!scheduledCues.TryGetValue(cue.Id, out var entry)
                            || !entry.Contains(LeadInTiming.Anchor(entry.Line)!.Value.TimeUs))
                            Error("槽位保留或冲突规则使前奏目标在起唱时不可见，请明确调整布局规则。", path, DiagnosticCode.PresentationTimeConflict);
                        // SDK 在活动区间起点取得目标装载。排队或替换截断前奏时应在编辑阶段拒绝。
                        else if (entry.Preparation is not { } preparation || entry.RevealTimeUs > preparation.StartUs
                            || entry.HideTimeUs < preparation.EndUs)
                            Error("分段或槽位冲突使前奏无法完整显示，请缩短前奏或调整调度规则。", path, DiagnosticCode.PresentationTimeConflict);
                    }
                }
                catch (Exception exception) when (exception is ArgumentException or InvalidOperationException or KeyNotFoundException)
                { Error(exception.Message, "programs[" + program.Id + "].leadIns"); }
            }
        return ValidationReport.From(issues);
    }

    private static void ValidateLeadInStyle(LeadInStyleSpec? style, string path, Action<string, string, DiagnosticCode> error)
    {
        if (style?.Placement is null || style.Shape is null || style.Animation is null
            || style.Appearance is null || style.Effects is null)
        {
            error("前奏样式缺少必需配置。", path, DiagnosticCode.InvalidDisplayProgram);
            return;
        }
        void CheckEnum<T>(T value, string field) where T : struct, Enum
        {
            if (!Enum.IsDefined(value))
                error("未知的前奏选项。", path + "." + field, DiagnosticCode.InvalidDisplayProgram);
        }
        void CheckRange(double value, double min, double max, string field)
        {
            if (!double.IsFinite(value) || value < min || value > max)
                error($"前奏参数必须在 {min} 到 {max} 之间。", path + "." + field, DiagnosticCode.InvalidDisplayProgram);
        }

        CheckEnum(style.Retention, "retention");
        var placement = style.Placement;
        CheckEnum(placement.Position, "placement.position");
        CheckEnum(placement.GapMode, "placement.gapMode");
        CheckRange(placement.GapPx, 0, 512, "placement.gapPx");
        CheckRange(placement.OffsetXPx, -2_000, 2_000, "placement.offsetXPx");
        CheckRange(placement.OffsetYPx, -2_000, 2_000, "placement.offsetYPx");

        var shape = style.Shape;
        CheckEnum(shape.Kind, "shape.kind");
        CheckRange(shape.Count, LeadInShapeSpec.MinCount, LeadInShapeSpec.MaxCount, "shape.count");
        CheckEnum(shape.SizeMode, "shape.sizeMode");
        CheckRange(shape.SizeRatio, 0.15, 2, "shape.sizeRatio");
        CheckRange(shape.FixedSizePx, 4, 512, "shape.fixedSizePx");
        CheckRange(shape.SpacingRatio, 0, 2, "shape.spacingRatio");
        CheckRange(shape.HeightRatio, 1, 6, "shape.heightRatio");
        CheckRange(shape.ColumnWidthRatio, 0.08, 1, "shape.columnWidthRatio");
        CheckEnum(shape.VerticalAlign, "shape.verticalAlign");
        CheckRange(shape.CornerRadiusRatio, 0, 0.5, "shape.cornerRadiusRatio");
        CheckEnum(shape.SvgColorMode, "shape.svgColorMode");
        if (shape.Kind == LeadInShapeKind.Text
            ? shape.MarkTexts.Length != shape.Count || shape.MarkTexts.Any(text => string.IsNullOrWhiteSpace(text) || text.Length > 64)
            : !shape.MarkTexts.IsEmpty)
            error("文字图形的每个单元需要 1 至 64 字符的非空白文字，其他图形不得携带文字。", path + ".shape.markTexts", DiagnosticCode.InvalidDisplayProgram);
        if (shape.Kind == LeadInShapeKind.CustomSvg)
        {
            if (string.IsNullOrWhiteSpace(shape.SvgXml) || Encoding.UTF8.GetByteCount(shape.SvgXml) > LeadInShapeSpec.MaximumSvgBytes)
                error("自定义 SVG 必须提供最多 64 KiB 的源码。", path + ".shape.svgXml", DiagnosticCode.InvalidDisplayProgram);
            else if (!IsSafeStaticSvgXml(shape.SvgXml, out string? reason))
                error(reason!, path + ".shape.svgXml", DiagnosticCode.InvalidDisplayProgram);
        }
        else if (shape.SvgXml is not null)
            error("非自定义 SVG 图形不得携带源码。", path + ".shape.svgXml", DiagnosticCode.InvalidDisplayProgram);

        var animation = style.Animation;
        CheckEnum(animation.Mode, "animation.mode");
        CheckEnum(animation.Direction, "animation.direction");
        CheckRange(animation.FlashCount, 0, 16, "animation.flashCount");
        CheckRange(animation.FlashDurationRatio, 0, 4, "animation.flashDurationRatio");
        CheckRange(animation.FlashMinOpacity, 0, 1, "animation.flashMinOpacity");
        CheckRange(animation.FlashTransitionRatio, 0, 1, "animation.flashTransitionRatio");
        CheckRange(animation.FeatherRatio, 0, 0.5, "animation.featherRatio");
        CheckRange(animation.ExtinguishTransitionRatio, 0, 1, "animation.extinguishTransitionRatio");
        CheckRange(animation.SlideAngleDeg, -360, 360, "animation.slideAngleDeg");
        CheckRange(animation.SlideDistancePx, 0, 512, "animation.slideDistancePx");
        CheckRange(animation.WaitingTimeUs, 0, 60_000_000, "animation.waitingTimeUs");
        CheckRange(animation.TimeOffsetUs, -10_000_000, 10_000_000, "animation.timeOffsetUs");

        var appearance = style.Appearance;
        CheckEnum(appearance.Mode, "appearance.mode");
        CheckRange(appearance.Opacity, 0, 1, "appearance.opacity");
        if (appearance.Mode == LeadInAppearanceMode.Custom ? appearance.Custom is not { IsValid: true } : appearance.Custom is not null)
            error("自定义模式需要有效的独立外观，自动模式不得携带独立外观。", path + ".appearance.custom", DiagnosticCode.InvalidStyleValue);
    }

    private static bool IsSafeStaticSvgXml(string svgXml, out string? reason)
    {
        XmlReaderSettings settings = new()
        {
            DtdProcessing = DtdProcessing.Prohibit,
            XmlResolver = null,
            ConformanceLevel = ConformanceLevel.Document,
            MaxCharactersInDocument = LeadInShapeSpec.MaximumSvgBytes,
            MaxCharactersFromEntities = 1,
        };
        try
        {
            using StringReader input = new(svgXml);
            using XmlReader reader = XmlReader.Create(input, settings);
            bool sawRoot = false;
            while (reader.Read())
            {
                if (reader.NodeType is XmlNodeType.ProcessingInstruction or XmlNodeType.DocumentType or XmlNodeType.EntityReference)
                {
                    reason = "自定义 SVG 禁止包含 DTD、实体或处理指令。";
                    return false;
                }
                if (reader.NodeType == XmlNodeType.Element)
                {
                    if (reader.NamespaceURI.Length > 0 && !string.Equals(reader.NamespaceURI, "http://www.w3.org/2000/svg", StringComparison.Ordinal))
                    {
                        reason = "自定义 SVG 仅支持标准 SVG 命名空间。";
                        return false;
                    }
                    if (!sawRoot)
                    {
                        if (!string.Equals(reader.LocalName, "svg", StringComparison.Ordinal))
                        {
                            reason = "自定义 SVG 根元素必须为 <svg>。";
                            return false;
                        }
                        sawRoot = true;
                    }
                    else if (string.Equals(reader.LocalName, "svg", StringComparison.Ordinal))
                    {
                        reason = "自定义 SVG 不支持嵌套 <svg>。";
                        return false;
                    }
                    if (reader.LocalName is not ("svg" or "g" or "defs" or "symbol" or "use" or "path"
                        or "rect" or "circle" or "ellipse" or "line" or "polyline" or "polygon" or "linearGradient"
                        or "radialGradient" or "stop" or "clipPath" or "mask" or "pattern" or "marker"
                        or "text" or "tspan" or "title" or "desc" or "filter" or "feGaussianBlur"
                        or "feOffset" or "feColorMatrix" or "feMerge" or "feMergeNode"))
                    {
                        reason = $"自定义 SVG 不支持元素 <{reader.LocalName}>。";
                        return false;
                    }
                    if (reader.MoveToFirstAttribute())
                    {
                        do
                        {
                            if (!IsSafeSvgAttribute(reader))
                            {
                                reason = $"自定义 SVG 属性 {reader.Name} 包含不支持的样式、命名空间或资源引用。";
                                return false;
                            }
                        } while (reader.MoveToNextAttribute());
                        reader.MoveToElement();
                    }
                }
            }
            if (!sawRoot)
            {
                reason = "自定义 SVG 缺少根元素。";
                return false;
            }
            reason = null;
            return true;
        }
        catch (XmlException error)
        {
            reason = $"自定义 SVG XML 无效：第 {error.LineNumber} 行 {error.LinePosition} 列。";
            return false;
        }
    }

    private static bool IsSafeSvgAttribute(XmlReader reader)
    {
        if (reader.NamespaceURI == "http://www.w3.org/2000/xmlns/") return true;
        if (reader.NamespaceURI.Length > 0 && !(reader.NamespaceURI == "http://www.w3.org/1999/xlink" && reader.LocalName == "href"))
            return false;
        string value = reader.Value.Trim();
        if (reader.LocalName == "href") return value.StartsWith('#') && value.Length > 1;
        if (reader.LocalName.StartsWith("on", StringComparison.OrdinalIgnoreCase)) return false;
        if (reader.LocalName == "style")
        {
            foreach (string declaration in value.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                int colon = declaration.IndexOf(':');
                if (colon < 1 || !IsSvgPaintProperty(declaration[..colon].Trim())
                    || !IsSafePaintValue(declaration[(colon + 1)..].Trim())) return false;
            }
            return true;
        }
        return IsSvgPaintProperty(reader.LocalName) ? IsSafePaintValue(value)
            : reader.LocalName is "id" or "class" or "viewBox" or "preserveAspectRatio" or "transform"
            or "x" or "y" or "width" or "height" or "rx" or "ry" or "cx" or "cy" or "r"
            or "x1" or "x2" or "y1" or "y2" or "fx" or "fy" or "dx" or "dy" or "points" or "d"
            or "gradientUnits" or "gradientTransform" or "spreadMethod" or "offset" or "clipPathUnits"
            or "maskUnits" or "maskContentUnits" or "patternUnits" or "patternContentUnits" or "patternTransform"
            or "markerUnits" or "markerWidth" or "markerHeight" or "refX" or "refY" or "orient"
            or "filterUnits" or "primitiveUnits" or "in" or "result" or "stdDeviation" or "type" or "values";
    }

    private static bool IsSvgPaintProperty(string name) => name is "fill" or "stroke" or "fill-rule" or "clip-rule"
        or "stroke-width" or "stroke-linecap" or "stroke-linejoin" or "stroke-miterlimit" or "stroke-dasharray"
        or "stroke-dashoffset" or "opacity" or "fill-opacity" or "stroke-opacity" or "stop-color" or "stop-opacity"
        or "color" or "clip-path" or "filter" or "mask" or "marker-start" or "marker-mid" or "marker-end"
        or "font-family" or "font-size" or "font-weight" or "text-anchor" or "display" or "visibility";

    // 静态属性值允许普通颜色、数值、颜色函数及本地片段，排除 CSS 转义与外部资源函数。
    private static bool IsSafePaintValue(string value) => StaticPaintValue().IsMatch(value);

    [GeneratedRegex(
        """^(?:[\w#.,% +\-]+|(?:rgb|rgba|hsl|hsla)\([\d.,% /+\-]+\)|url\(\s*['"]?#[\w.:-]+['"]?\s*\))$""",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex StaticPaintValue();

    private static bool Intersects(TimeRange first, TimeRange second) => first.StartUs < second.EndUs && second.StartUs < first.EndUs;
}
