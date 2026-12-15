using MakoKaraGenerator.Core.Projects;
using Type = MakoKaraGenerator.Core.StyleExpressions.StyleExpressionValueType;
using static MakoKaraGenerator.Core.StyleExpressions.StyleExpressionValueType;

namespace MakoKaraGenerator.Core.StyleExpressions;

internal static class StyleExpressionTypeChecker
{
    internal static void Check(ExpressionNode root, StyleExpressionResultKind expected)
    {
        Type slot = expected switch
        {
            StyleExpressionResultKind.Color => Color,
            StyleExpressionResultKind.Stops => Stops,
            _ => throw root.Range.Error("InvalidResultKind", "未知的样式槽位结果类型。"),
        };
        Require(root, Infer(root), slot);
    }

    private static Type Infer(ExpressionNode node)
    {
        var types = node.Children.Select(Infer).ToArray();
        switch (node.Kind)
        {
            case NodeKind.Literal:
                return node.Token.Value switch { RgbaColor => Color, bool => Bool, _ => Number };
            case NodeKind.Binding:
                return node.Token.Text switch { "color" => NullableColor, "colors" => ColorArray, _ => Number };
            case NodeKind.Array:
                for (int i = 0; i < types.Length; i++) Require(node.Children[i], types[i], Color);
                return types.Length == 0 ? ColorArray : NonEmptyColorArray;
            case NodeKind.Unary:
                Type operand = node.Token.Text == "!" ? Bool : Number;
                Require(node.Children[0], types[0], operand);
                return operand;
            case NodeKind.Conditional:
                Require(node.Children[0], types[0], Bool);
                return Common(types[1], types[2]) ?? throw Mismatch(node, "条件表达式的两个分支类型不兼容。");
            case NodeKind.Binary:
                return Binary(node, types[0], types[1]);
            case NodeKind.Call:
                return Call(node, types);
            default:
                throw new InvalidOperationException();
        }
    }

    private static Type Binary(ExpressionNode node, Type left, Type right)
    {
        switch (node.Token.Text)
        {
            case "??":
                if (left is Color or NullableColor && right is Color or NullableColor)
                    return left == Color || right == Color ? Color : NullableColor;
                if (IsArray(left) && IsArray(right))
                    return left == NonEmptyColorArray || right == NonEmptyColorArray ? NonEmptyColorArray : ColorArray;
                throw Mismatch(node, "回退运算的两侧必须同为颜色或同为颜色数组。");
            case "==":
            case "!=":
                if (Common(left, right) is Color or NullableColor or Number or Bool) return Bool;
                throw Mismatch(node, "相等比较需要兼容的颜色、数字或布尔值。");
            case "&&":
            case "||":
                Require(node.Children[0], left, Bool);
                Require(node.Children[1], right, Bool);
                return Bool;
            default:
                Require(node.Children[0], left, Number);
                Require(node.Children[1], right, Number);
                return node.Token.Text is "<" or ">" or "<=" or ">=" ? Bool : Number;
        }
    }

    private static Type Call(ExpressionNode node, Type[] types)
    {
        string name = node.Token.Text;
        int arity = name switch
        {
            "hardStops" or "softStops" or "first" or "last" or "reverse" or "mixAll" or "luminance" => 1,
            "bandStops" or "hueShift" or "lighten" or "darken" or "setLightness" or "saturate" or
                "desaturate" or "alpha" or "scaleAlpha" or "at" or "take" or "concat" => 2,
            "mix" or "contrastColor" or "clamp" or "lerp" => 3,
            "stops" => -1,
            _ => throw node.Token.Range.Error("UnknownIdentifier", $"未知样式函数“{name}”。"),
        };
        if (arity >= 0 && types.Length != arity)
            throw node.Range.Error("InvalidArgumentCount", $"函数 {name} 需要 {arity} 个参数，实际收到 {types.Length} 个。");

        void Need(int i, Type expected) => Require(node.Children[i], types[i], expected);
        void Broadcast(int i)
        {
            if (!IsArray(types[i])) Need(i, Color);
        }

        switch (name)
        {
            case "stops":
                if (types.Length < 4 || types.Length % 2 != 0 || types.Length > 2 * StyleExpressionLimits.MaxOutputStops)
                    throw node.Range.Error("InvalidArgumentCount", "stops 需要至少两组位置与颜色，且须符合色标数量上限。");
                for (int i = 0; i < types.Length; i++) Need(i, i % 2 == 0 ? Number : Color);
                return Stops;
            case "hardStops":
            case "softStops":
            case "bandStops":
                Need(0, NonEmptyColorArray);
                if (name == "bandStops") Need(1, Number);
                return Stops;
            case "first":
            case "last":
            case "mixAll":
                Need(0, ColorArray);
                return types[0] == NonEmptyColorArray ? Color : NullableColor;
            case "at":
            case "take":
                Need(0, ColorArray);
                Need(1, Number);
                return name == "at" ? NullableColor : ColorArray;
            case "reverse":
                Need(0, ColorArray);
                return types[0];
            case "concat":
                Need(0, ColorArray);
                Need(1, ColorArray);
                return types.Contains(NonEmptyColorArray) ? NonEmptyColorArray : ColorArray;
            case "luminance":
                Need(0, Color);
                return Number;
            case "clamp":
            case "lerp":
                for (int i = 0; i < types.Length; i++) Need(i, Number);
                return Number;
            case "contrastColor":
                Broadcast(0);
                Need(1, Color);
                Need(2, Color);
                return types[0];
            case "mix":
                Broadcast(0);
                if (IsArray(types[0])) Need(1, Color);
                else Broadcast(1);
                Need(2, Number);
                return IsArray(types[1]) ? types[1] : types[0];
            default:
                Broadcast(0);
                Need(1, Number);
                return types[0];
        }
    }

    private static bool IsArray(Type type) => type is ColorArray or NonEmptyColorArray;
    private static Type? Common(Type a, Type b)
    {
        if (a == b) return a;
        if (a is Color or NullableColor && b is Color or NullableColor) return NullableColor;
        return IsArray(a) && IsArray(b) ? ColorArray : null;
    }

    private static void Require(ExpressionNode node, Type actual, Type expected)
    {
        if (actual == expected || Common(actual, expected) == expected) return;
        if (expected == Color && actual == NullableColor)
            throw node.Range.Error("NullableColorFallbackRequired", "颜色可能为空，请使用 ?? #默认色 提供回退色。");
        if (expected == NonEmptyColorArray && actual == ColorArray)
            throw node.Range.Error("EmptyColorArrayFallbackRequired", "颜色数组可能为空，请使用 ?? [#默认色] 提供回退色。");
        throw Mismatch(node, $"需要 {expected} 类型，实际为 {actual}。");
    }

    private static StyleExpressionException Mismatch(ExpressionNode node, string message) => node.Range.Error("TypeMismatch", message);
}
