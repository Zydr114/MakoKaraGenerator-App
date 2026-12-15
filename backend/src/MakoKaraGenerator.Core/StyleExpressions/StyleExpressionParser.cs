using System.Collections.Immutable;

namespace MakoKaraGenerator.Core.StyleExpressions;

internal sealed class StyleExpressionParser
{
    private readonly StyleExpressionLexer _lexer;
    private Token _current;
    private int _nodes;
    internal bool UsesPerformer { get; private set; }

    internal StyleExpressionParser(string source)
    {
        _lexer = new(source);
        _current = _lexer.Next();
    }

    internal ExpressionNode Parse()
    {
        var root = Conditional(0);
        if (_current.Kind != TokenKind.End) throw Syntax("表达式结尾存在多余内容。");
        return root;
    }

    private ExpressionNode Conditional(int depth)
    {
        CheckDepth(depth);
        var condition = Binary(1, depth);
        if (_current.Text != "?") return condition;
        var op = Read();
        var yes = Conditional(depth + 1);
        Expect(":");
        var no = Conditional(depth + 1);
        return Node(NodeKind.Conditional, op, condition.Range.Through(no.Range), [condition, yes, no]);
    }

    private ExpressionNode Binary(int minimum, int depth)
    {
        var left = Unary(depth);
        while (Precedence(_current.Text) >= minimum)
        {
            var op = Read();
            if (op.Text == "|>")
            {
                if (_current.Kind != TokenKind.Identifier)
                    throw Syntax("管道右侧需要函数名或函数调用。");
                left = Call(Read(), left, depth);
                if (Precedence(_current.Text) > Precedence("|>"))
                    throw Syntax("管道右侧只能是函数调用。请用括号包围管道表达式后再参与算术运算。");
            }
            else
            {
                var right = Binary(Precedence(op.Text) + 1, depth);
                left = Node(NodeKind.Binary, op, left.Range.Through(right.Range), [left, right]);
            }
        }
        return left;
    }

    private static int Precedence(string op) => op switch
    {
        "||" => 1, "&&" => 2, "==" or "!=" => 3, "<" or "<=" or ">" or ">=" => 4,
        "??" => 5, "|>" => 6, "+" or "-" => 7, "*" or "/" => 8, _ => 0,
    };

    private ExpressionNode Unary(int depth)
    {
        CheckDepth(depth);
        if (_current.Text is not ("!" or "-")) return Primary(depth);
        var op = Read();
        var operand = Unary(depth + 1);
        return Node(NodeKind.Unary, op, op.Range.Through(operand.Range), [operand]);
    }

    private ExpressionNode Primary(int depth)
    {
        var token = Read();
        if (token.Kind is TokenKind.Number or TokenKind.Color)
            return Node(NodeKind.Literal, token, token.Range, []);
        if (token.Text is "true" or "false")
            return Node(NodeKind.Literal, token with { Value = token.Text == "true" }, token.Range, []);
        if (token.Text == "(")
        {
            var inner = Conditional(depth + 1);
            var end = Expect(")");
            var range = token.Range.Through(end.Range);
            if (inner.Depth >= StyleExpressionLimits.MaxNestingDepth) throw range.Budget("表达式超过嵌套深度上限。");
            return inner with { Range = range, Depth = inner.Depth + 1 };
        }
        if (token.Text == "[") return Sequence(NodeKind.Array, token, null, "]", depth);
        if (token.Kind == TokenKind.Identifier)
        {
            if (_current.Text == "(") return Call(token, null, depth);
            if (token.Text != "performer")
                throw token.Range.Error("UnknownIdentifier", $"未知标识符“{token.Text}”。");
            Expect(".");
            var member = _current;
            if (member.Text is not ("colors" or "color" or "count"))
                throw member.Range.Error("UnknownIdentifier", $"未知演唱者成员“{member.Text}”。");
            Read();
            UsesPerformer = true;
            return Node(NodeKind.Binding, member, token.Range.Through(member.Range), []);
        }
        throw token.Range.Error("UnexpectedToken", "此处需要字面量、演唱者绑定、数组或函数调用。");
    }

    private ExpressionNode Call(Token name, ExpressionNode? piped, int depth)
    {
        if (_current.Text != "(")
            return Node(NodeKind.Call, name, piped!.Range.Through(name.Range), [piped]);
        Read();
        return Sequence(NodeKind.Call, name, piped, ")", depth);
    }

    private ExpressionNode Sequence(NodeKind kind, Token token, ExpressionNode? piped, string end, int depth)
    {
        var items = ImmutableArray.CreateBuilder<ExpressionNode>();
        if (piped is not null) items.Add(piped);
        if (_current.Text != end)
        {
            while (true)
            {
                if (kind == NodeKind.Array && items.Count >= StyleExpressionLimits.MaxArrayElements)
                    throw _current.Range.Budget("颜色数组超过元素数量上限。");
                items.Add(Conditional(depth + 1));
                if (_current.Text != ",") break;
                Read();
            }
        }
        var closing = Expect(end);
        return Node(kind, token, (piped?.Range ?? token.Range).Through(closing.Range), items.ToImmutable());
    }

    private ExpressionNode Node(NodeKind kind, Token token, SourceRange range, ImmutableArray<ExpressionNode> children)
    {
        if (++_nodes > StyleExpressionLimits.MaxAstNodes) throw range.Budget("表达式超过语法树节点数上限。");
        var node = new ExpressionNode(kind, token, range, children);
        if (node.Depth > StyleExpressionLimits.MaxNestingDepth) throw range.Budget("表达式超过嵌套深度上限。");
        return node;
    }

    private void CheckDepth(int depth)
    {
        if (depth > StyleExpressionLimits.MaxNestingDepth) throw _current.Range.Budget("表达式超过嵌套深度上限。");
    }

    private Token Expect(string text) => _current.Text == text ? Read() : throw Syntax($"此处需要“{text}”。");
    private StyleExpressionException Syntax(string message) => _current.Range.Error("UnexpectedToken", message);
    private Token Read()
    {
        var previous = _current;
        _current = _lexer.Next();
        return previous;
    }
}
