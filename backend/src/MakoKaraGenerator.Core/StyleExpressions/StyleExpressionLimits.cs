namespace MakoKaraGenerator.Core.StyleExpressions;

/// <summary>样式表达式编译和求值共享的资源上限。</summary>
public static class StyleExpressionLimits
{
    /// <summary>源码 UTF-16 单元数上限。</summary>
    public const int MaxSourceLength = 2048;
    /// <summary>管道脱糖后的语法树节点数上限。</summary>
    public const int MaxAstNodes = 128;
    /// <summary>括号、调用、运算等最多可嵌套的层数。</summary>
    public const int MaxNestingDepth = 16;
    /// <summary>单次求值产生的渐变色标数上限。</summary>
    public const int MaxOutputStops = 256;
    /// <summary>单个颜色数组的元素数上限。</summary>
    public const int MaxArrayElements = 256;
}
