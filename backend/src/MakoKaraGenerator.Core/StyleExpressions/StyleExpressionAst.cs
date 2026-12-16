using System.Collections.Immutable;

namespace MakoKaraGenerator.Core.StyleExpressions;

internal readonly record struct SourceRange(int Offset, int Length)
{
    internal int End => Offset + Length;
    internal SourceRange Through(SourceRange end) => new(Offset, end.End - Offset);
    internal StyleExpressionException Error(string code, string message) =>
        new([new(code, message, Offset, Length)]);
    internal StyleExpressionException Budget(string message) => Error("BudgetExceeded", message);
}

internal enum NodeKind { Literal, Binding, Array, Call, Unary, Binary, Conditional }

/// <summary>管道在解析时折叠为普通调用，后续阶段共享同一棵不可变树。</summary>
internal sealed record ExpressionNode(NodeKind Kind, Token Token, SourceRange Range, ImmutableArray<ExpressionNode> Children)
{
    internal int Depth { get; init; } = Kind is NodeKind.Literal or NodeKind.Binding
        ? 0 : 1 + (Children.IsEmpty ? 0 : Children.Max(child => child.Depth));
}

internal enum TokenKind { End, Symbol, Identifier, Number, Color }
internal readonly record struct Token(TokenKind Kind, string Text, SourceRange Range, object? Value = null);
