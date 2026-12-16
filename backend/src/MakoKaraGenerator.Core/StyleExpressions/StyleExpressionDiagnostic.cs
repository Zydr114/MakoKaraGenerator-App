using System.Collections.Immutable;

namespace MakoKaraGenerator.Core.StyleExpressions;

/// <summary>带原始源码位置的编译或求值诊断。</summary>
/// <param name="Code">供调用方识别的稳定错误码。</param>
/// <param name="Message">面向作者的中文说明。</param>
/// <param name="Offset">从零开始的 UTF-16 偏移。</param>
/// <param name="Length">涉及的 UTF-16 单元数，在输入末尾可以为零。</param>
public sealed record StyleExpressionDiagnostic(string Code, string Message, int Offset, int Length);

/// <summary>样式表达式编译或求值失败，包含对应源码诊断。</summary>
public sealed class StyleExpressionException : Exception
{
    /// <summary>用编译器或求值器报告的诊断创建异常。</summary>
    public StyleExpressionException(ImmutableArray<StyleExpressionDiagnostic> diagnostics)
        : base(diagnostics.IsDefaultOrEmpty ? "样式表达式无效。" : diagnostics[0].Message)
    {
        Diagnostics = diagnostics.IsDefault ? [] : diagnostics;
    }

    /// <summary>发生错误时的源码诊断。</summary>
    public ImmutableArray<StyleExpressionDiagnostic> Diagnostics { get; }
}
