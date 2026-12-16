using System.Collections.Immutable;
using System.Diagnostics.CodeAnalysis;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Core.StyleExpressions;

/// <summary>通过预算与静态类型检查的不可变样式表达式。相等性由源码原文和槽位类型决定。</summary>
/// <remarks>数值均为有限 double。内置 clamp 自动交换倒置的上下界；at 与 take 向零截断索引或数量。</remarks>
public sealed record StyleExpression
{
    private readonly ExpressionNode _root;
    private readonly Lazy<object>? _constant;

    private StyleExpression(string source, StyleExpressionResultKind expected, ExpressionNode root, bool usesPerformer)
    {
        Source = source;
        ExpectedResult = expected;
        UsesPerformer = usesPerformer;
        _root = root;
        if (!usesPerformer) _constant = new Lazy<object>(() => new StyleExpressionEvaluator([]).Evaluate(root)!);
    }

    /// <summary>保留空白和大小写的源码原文，所有诊断均以此文本为基准。</summary>
    public string Source { get; }

    /// <summary>编译时要求的结果类型。</summary>
    public StyleExpressionResultKind ExpectedResult { get; }

    /// <summary>语法树是否引用演唱者上下文，包含短路分支内的引用。</summary>
    public bool UsesPerformer { get; }

    /// <summary>编译并检查样式表达式，失败时返回带源码范围的诊断。</summary>
    public static bool TryParse(string? source, StyleExpressionResultKind expectedResult,
        [NotNullWhen(true)] out StyleExpression? expression, out ImmutableArray<StyleExpressionDiagnostic> diagnostics)
    {
        expression = null;
        try
        {
            var range = new SourceRange(0, source?.Length ?? 0);
            if (range.Length > StyleExpressionLimits.MaxSourceLength) throw range.Budget("表达式超过源码长度上限。");
            if (string.IsNullOrWhiteSpace(source)) throw range.Error("EmptySource", "样式表达式不能为空。");
            var parser = new StyleExpressionParser(source);
            var root = parser.Parse();
            StyleExpressionTypeChecker.Check(root, expectedResult);
            expression = new(source, expectedResult, root, parser.UsesPerformer);
            diagnostics = [];
            return true;
        }
        catch (StyleExpressionException error)
        {
            diagnostics = error.Diagnostics;
            return false;
        }
    }

    /// <summary>编译表达式，失败时抛出 <see cref="StyleExpressionException"/>。</summary>
    public static StyleExpression Parse(string source, StyleExpressionResultKind expectedResult) =>
        TryParse(source, expectedResult, out var expression, out var diagnostics)
            ? expression : throw new StyleExpressionException(diagnostics);

    /// <summary>使用有序的演唱者颜色求单色结果，失败时返回诊断。</summary>
    public bool TryEvaluateColor(ReadOnlySpan<RgbaColor> performerColors, out RgbaColor color,
        out ImmutableArray<StyleExpressionDiagnostic> diagnostics) =>
        TryEvaluate(StyleExpressionResultKind.Color, performerColors, out color, out diagnostics);

    /// <summary>使用有序的演唱者颜色求渐变色标，失败时返回诊断。</summary>
    public bool TryEvaluateStops(ReadOnlySpan<RgbaColor> performerColors, out ImmutableArray<GradientStop> stops,
        out ImmutableArray<StyleExpressionDiagnostic> diagnostics) =>
        TryEvaluate(StyleExpressionResultKind.Stops, performerColors, out stops, out diagnostics);

    /// <summary>求单色结果，失败时抛出 <see cref="StyleExpressionException"/>。</summary>
    public RgbaColor EvaluateColor(ReadOnlySpan<RgbaColor> performerColors) =>
        (RgbaColor)Evaluate(StyleExpressionResultKind.Color, performerColors);

    /// <summary>求渐变色标，失败时抛出 <see cref="StyleExpressionException"/>。</summary>
    public ImmutableArray<GradientStop> EvaluateStops(ReadOnlySpan<RgbaColor> performerColors) =>
        (ImmutableArray<GradientStop>)Evaluate(StyleExpressionResultKind.Stops, performerColors);

    /// <summary>按源码的序数相等性及槽位类型比较。</summary>
    public bool Equals(StyleExpression? other) => other is not null && Source == other.Source && ExpectedResult == other.ExpectedResult;

    /// <inheritdoc/>
    public override int GetHashCode() => HashCode.Combine(Source, ExpectedResult);

    private object Evaluate(StyleExpressionResultKind kind, ReadOnlySpan<RgbaColor> performers)
    {
        if (kind != ExpectedResult) throw _root.Range.Error("ResultKindMismatch", "求值入口与表达式的槽位类型不匹配。");
        return _constant?.Value ?? new StyleExpressionEvaluator(performers).Evaluate(_root)!;
    }

    private bool TryEvaluate<T>(StyleExpressionResultKind kind, ReadOnlySpan<RgbaColor> performers,
        out T result, out ImmutableArray<StyleExpressionDiagnostic> diagnostics) where T : struct
    {
        try
        {
            result = (T)Evaluate(kind, performers);
            diagnostics = [];
            return true;
        }
        catch (StyleExpressionException error)
        {
            result = default;
            diagnostics = error.Diagnostics;
            return false;
        }
    }
}
