using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using Palette = System.Collections.Immutable.ImmutableArray<MakoKaraGenerator.Core.Projects.RgbaColor>;

namespace MakoKaraGenerator.Core.StyleExpressions;

/// <summary>只对已经通过类型检查的树求值。上下文按调用借用，只有数组绑定需要快照。</summary>
internal ref struct StyleExpressionEvaluator(ReadOnlySpan<RgbaColor> performers)
{
    private readonly ReadOnlySpan<RgbaColor> _performers = performers;
    private Palette _palette;

    internal object? Evaluate(ExpressionNode node, bool allowNonFiniteResult = false)
    {
        var args = node.Children;
        switch (node.Kind)
        {
            case NodeKind.Literal:
                return node.Token.Value;
            case NodeKind.Binding:
                if (node.Token.Text == "count") return (double)_performers.Length;
                if (node.Token.Text == "color") return _performers.IsEmpty ? null : _performers[0];
                CheckArrayLength(_performers.Length, node.Range);
                if (_palette.IsDefault) _palette = ImmutableArray.Create(_performers);
                return _palette;
            case NodeKind.Array:
                var array = ImmutableArray.CreateBuilder<RgbaColor>(args.Length);
                foreach (var item in args) array.Add((RgbaColor)Evaluate(item)!);
                return array.MoveToImmutable();
            case NodeKind.Conditional:
                return Evaluate((bool)Evaluate(args[0])! ? args[1] : args[2], allowNonFiniteResult);
            case NodeKind.Unary:
                var operand = Evaluate(args[0], allowNonFiniteResult);
                return node.Token.Text == "!" ? !(bool)operand! : -(double)operand!;
            case NodeKind.Binary:
                return Binary(node, allowNonFiniteResult);
            case NodeKind.Call:
                return EvaluateCall(node, allowNonFiniteResult);
            default:
                throw new InvalidOperationException();
        }
    }

    private object? EvaluateCall(ExpressionNode node, bool allowNonFiniteResult)
    {
        var values = new object?[node.Children.Length];
        string name = node.Token.Text;
        for (int i = 0; i < values.Length; i++)
        {
            // at 的索引和 stops 的位置直接处理非有限结果；参数内部的其他运算仍须有限。
            bool handlesNonFinite = name == "at" && i == 1 || name == "stops" && i % 2 == 0;
            values[i] = Evaluate(node.Children[i], handlesNonFinite);
        }
        return Call(node, values, allowNonFiniteResult);
    }

    private object? Binary(ExpressionNode node, bool allowNonFiniteResult)
    {
        string op = node.Token.Text;
        var left = Evaluate(node.Children[0]);
        var rhs = node.Children[1];
        switch (op)
        {
            case "??": return left is null or Palette { IsEmpty: true } ? Evaluate(rhs) : left;
            case "||": return (bool)left! || (bool)Evaluate(rhs)!;
            case "&&": return (bool)left! && (bool)Evaluate(rhs)!;
        }

        var right = Evaluate(rhs);
        if (op == "==") return Equals(left, right);
        if (op == "!=") return !Equals(left, right);
        double a = (double)left!, b = (double)right!;
        return op switch
        {
            "<" => a < b, "<=" => a <= b, ">" => a > b, ">=" => a >= b,
            "+" => NumberResult(a + b, node, allowNonFiniteResult), "-" => NumberResult(a - b, node, allowNonFiniteResult),
            "*" => NumberResult(a * b, node, allowNonFiniteResult), "/" => NumberResult(a / b, node, allowNonFiniteResult),
            _ => throw new InvalidOperationException(),
        };
    }

    private static double NumberResult(double value, ExpressionNode node, bool allowNonFinite) => allowNonFinite || double.IsFinite(value)
        ? value : throw node.Range.Error("NonFiniteNumber", "数值运算产生了非有限结果。");

    private static void CheckArrayLength(int length, SourceRange range)
    {
        if (length > StyleExpressionLimits.MaxArrayElements) throw range.Budget("颜色数组超过元素数量上限。");
    }

    private static object? Call(ExpressionNode node, object?[] args, bool allowNonFiniteResult)
    {
        Palette Colors(int i) => (Palette)args[i]!;
        double Number(int i) => (double)args[i]!;
        RgbaColor Color(int i) => (RgbaColor)args[i]!;
        string name = node.Token.Text;
        switch (name)
        {
            case "stops":
                return ExplicitStops(node, args);
            case "softStops":
            case "hardStops":
            case "bandStops":
                return PaletteStops(node, Colors(0), name == "bandStops" ? Number(1) : 0);
            case "first":
            case "last":
            case "mixAll":
                var palette = Colors(0);
                if (palette.IsEmpty) return null;
                return name switch { "first" => palette[0], "last" => palette[^1], _ => OklchColor.MixAllOklab(palette.AsSpan()) };
            case "at":
                var indexed = Colors(0);
                double index = Math.Truncate(Number(1));
                if (!double.IsFinite(index)) return null;
                if (index < 0) index += indexed.Length;
                return index >= 0 && index < indexed.Length ? indexed[(int)index] : null;
            case "take":
                var source = Colors(0);
                int count = (int)Math.Clamp(Number(1), 0, source.Length);
                return source[..count];
            case "reverse":
                return Colors(0).AsEnumerable().Reverse().ToImmutableArray();
            case "concat":
                var left = Colors(0);
                var right = Colors(1);
                CheckArrayLength(left.Length + right.Length, node.Range);
                return left.AddRange(right);
            case "luminance":
                return OklchColor.RelativeLuminance(Color(0));
            case "clamp":
                return Math.Clamp(Number(0), Math.Min(Number(1), Number(2)), Math.Max(Number(1), Number(2)));
            case "lerp":
                return NumberResult(double.Lerp(Number(0), Number(1), Number(2)), node, allowNonFiniteResult);
            case "mix":
                return args[1] is Palette
                    ? Broadcast(args[1]!, c => OklchColor.MixOklch(Color(0), c, Number(2)))
                    : Broadcast(args[0]!, c => OklchColor.MixOklch(c, Color(1), Number(2)));
            case "contrastColor":
                return Broadcast(args[0]!, c => OklchColor.ContrastColor(c, Color(1), Color(2)));
            default:
                Func<RgbaColor, double, RgbaColor> transform = name switch
                {
                    "hueShift" => OklchColor.ShiftHue, "lighten" => OklchColor.Lighten,
                    "darken" => OklchColor.Darken, "setLightness" => OklchColor.SetLightness,
                    "saturate" => OklchColor.Saturate, "desaturate" => OklchColor.Desaturate,
                    "alpha" => OklchColor.WithAlpha, "scaleAlpha" => OklchColor.ScaleAlpha,
                    _ => throw new InvalidOperationException(),
                };
                return Broadcast(args[0]!, c => transform(c, Number(1)));
        }
    }

    private static object Broadcast(object value, Func<RgbaColor, RgbaColor> transform)
    {
        if (value is RgbaColor color) return transform(color);
        var palette = (Palette)value;
        var result = ImmutableArray.CreateBuilder<RgbaColor>(palette.Length);
        foreach (var item in palette) result.Add(transform(item));
        return result.MoveToImmutable();
    }

    private static ImmutableArray<GradientStop> ExplicitStops(ExpressionNode node, object?[] args)
    {
        var result = ImmutableArray.CreateBuilder<GradientStop>(args.Length / 2);
        double previous = 0;
        for (int i = 0; i < args.Length; i += 2)
        {
            double offset = (double)args[i]!;
            if (!double.IsFinite(offset) || offset < previous || offset > 1 ||
                i == 0 && offset != 0 || i == args.Length - 2 && offset != 1)
                throw node.Children[i].Range.Error("InvalidStopsOutput", "色标位置必须从 0 到 1 单调不减，且包含两个端点。");
            result.Add(new(offset, (RgbaColor)args[i + 1]!));
            previous = offset;
        }
        return result.MoveToImmutable();
    }

    private static ImmutableArray<GradientStop> PaletteStops(ExpressionNode node, Palette colors, double feather)
    {
        int n = colors.Length;
        if (n == 1) return [new(0, colors[0]), new(1, colors[0])];
        bool soft = node.Token.Text == "softStops";
        int count = soft ? n : 2 * n;
        if (count > StyleExpressionLimits.MaxOutputStops) throw node.Range.Budget("渐变色标超过数量上限。");
        var stops = ImmutableArray.CreateBuilder<GradientStop>(count);
        stops.Add(new(0, colors[0]));
        if (soft)
        {
            for (int i = 1; i < n - 1; i++) stops.Add(new((double)i / (n - 1), colors[i]));
        }
        else
        {
            // 先在色带坐标中计算再归一化，全羽化时相邻端点精确相等。
            double half = Math.Clamp(feather, 0, 1) * .5;
            for (int i = 1; i < n; i++)
            {
                stops.Add(new((i - half) / n, colors[i - 1]));
                stops.Add(new((i + half) / n, colors[i]));
            }
        }
        stops.Add(new(1, colors[^1]));
        return stops.MoveToImmutable();
    }
}
