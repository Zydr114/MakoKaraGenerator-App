namespace MakoKaraGenerator.Core.StyleExpressions;

/// <summary>样式槽位接受的表达式结果。</summary>
public enum StyleExpressionResultKind
{
    /// <summary>单个非空 RGBA 颜色。</summary>
    Color,
    /// <summary>覆盖 [0, 1] 的渐变色标序列。</summary>
    Stops,
}

/// <summary>表达式的静态类型，包含对可空性和非空数组的保证。</summary>
public enum StyleExpressionValueType
{
    /// <summary>非空颜色。</summary>
    Color,
    /// <summary>可能缺失的单色。</summary>
    NullableColor,
    /// <summary>可能为空的颜色数组。</summary>
    ColorArray,
    /// <summary>包含至少一个元素的颜色数组。</summary>
    NonEmptyColorArray,
    /// <summary>渐变色标序列。</summary>
    Stops,
    /// <summary>有限双精度数值。</summary>
    Number,
    /// <summary>布尔值。</summary>
    Bool,
}
