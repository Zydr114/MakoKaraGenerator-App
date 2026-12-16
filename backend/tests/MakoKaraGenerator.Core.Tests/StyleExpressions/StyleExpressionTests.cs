using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.StyleExpressions;
using static MakoKaraGenerator.Core.StyleExpressions.StyleExpressionResultKind;

namespace MakoKaraGenerator.Core.Tests.StyleExpressions;

public sealed class StyleExpressionTests
{
    [Theory]
    [InlineData("performer.color", "NullableColorFallbackRequired")]
    [InlineData("alpha(performer.color, .5)", "NullableColorFallbackRequired")]
    [InlineData("first([performer.color])", "NullableColorFallbackRequired")]
    [InlineData("hardStops(performer.colors)", "EmptyColorArrayFallbackRequired")]
    [InlineData("softStops(true ? [#fff] : [])", "EmptyColorArrayFallbackRequired")]
    [InlineData("bandStops(take([#fff], 1), .5)", "EmptyColorArrayFallbackRequired")]
    [InlineData("#ffeeZ0", "InvalidColorLiteral")]
    [InlineData("#12", "InvalidColorLiteral")]
    [InlineData("performer.name", "UnknownIdentifier")]
    [InlineData("unknown.color", "UnknownIdentifier")]
    public void 编译时拒绝非法输入并定位源码(string source, string code)
    {
        Assert.False(StyleExpression.TryParse(source, Color, out var expression, out var diagnostics));
        Assert.Null(expression);
        var error = Assert.Single(diagnostics);
        Assert.Equal(code, error.Code);
        Assert.InRange(error.Offset, 0, source.Length - 1);
        Assert.InRange(error.Length, 1, source.Length - error.Offset);
    }

    [Fact]
    public void 回退数组管道广播并构造渐变()
    {
        var fx = StyleExpression.Parse("(performer.colors ?? [#F008]) |> alpha(50%) |> hardStops", Stops);
        Assert.True(fx.UsesPerformer);
        RgbaColor red = new(255, 0, 0, 128);
        Assert.Equal([new GradientStop(0, red), new GradientStop(1, red)], fx.EvaluateStops([]).ToArray());
        RgbaColor blue = new(0, 0, 255, 128);
        Assert.Equal([new GradientStop(0, red), new(.5, red), new(.5, blue), new(1, blue)],
            fx.EvaluateStops([red, blue]).ToArray());
    }

    [Theory]
    [InlineData("true || 1 / 0 > 1 ? #abc : #fff")]
    [InlineData("false && 1 / 0 > 1 ? #fff : #abc")]
    [InlineData("false ? #fff : 2 + 3 * 4 == 14 ? #abc : alpha(#fff, 1/0)")]
    [InlineData("first([] ?? [#abc] ?? [alpha(#fff, 1/0)])")]
    [InlineData("(#fff |> luminance) + 1 == 2 ? #abc : #000")]
    [InlineData("at(reverse(concat([], [#abc, #fff])), -1) ?? #fff")]
    [InlineData("mixAll(take([#abc], clamp(2, 1, 0))) ?? #fff")]
    [InlineData("mix(#fff, [#abc], lerp(0, 1, 1)) |> last()")]
    public void 运算符优先级短路与集合运算(string source)
    {
        var fx = StyleExpression.Parse(source, Color);
        Assert.False(fx.UsesPerformer);
        Assert.Equal(new RgbaColor(170, 187, 204), fx.EvaluateColor([]));
    }

    [Theory]
    [InlineData("stops(.1, #fff, 1, #000)")]
    [InlineData("stops(0, #fff, .9, #000, .8, #fff, 1, #fff)")]
    [InlineData("stops(0, #fff, .9, #000)")]
    [InlineData("stops(0, #fff, 1/0, #000)")]
    public void 非法色标在求值处诊断(string source)
    {
        var fx = StyleExpression.Parse(source, Stops);
        Assert.False(fx.TryEvaluateStops([], out _, out var errors));
        Assert.Equal("InvalidStopsOutput", Assert.Single(errors).Code);
        Assert.Equal(errors, Assert.Throws<StyleExpressionException>(() => fx.EvaluateStops([])).Diagnostics);
    }

    [Fact]
    public void 输入深度和输出预算()
    {
        Assert.False(StyleExpression.TryParse(new string(' ', 2048) + "#fff", Color, out _, out _));
        Assert.True(StyleExpression.TryParse(new string('(', 16) + "#fff" + new string(')', 16), Color, out _, out _));
        Assert.False(StyleExpression.TryParse(new string('(', 17) + "#fff" + new string(')', 17), Color, out _, out _));
        Assert.False(StyleExpression.TryParse("first([" + string.Join(',', Enumerable.Repeat("#fff", 127)) + "])", Color, out _, out _));
        Assert.True(StyleExpression.TryParse("first([" + string.Join(',', Enumerable.Repeat("#fff", 126)) + "])", Color, out _, out _));
        var lengthLimit = "#fff".PadRight(StyleExpressionLimits.MaxSourceLength);
        Assert.True(StyleExpression.TryParse(lengthLimit, Color, out _, out _));
        var fx = StyleExpression.Parse("hardStops(performer.colors ?? [#fff])", Stops);
        Assert.Equal(256, fx.EvaluateStops(new RgbaColor[128]).Length);
        Assert.False(fx.TryEvaluateStops(new RgbaColor[129], out _, out _));
        fx = StyleExpression.Parse("softStops(concat(performer.colors, [#fff]))", Stops);
        Assert.Equal(256, fx.EvaluateStops(new RgbaColor[255]).Length);
        Assert.False(fx.TryEvaluateStops(new RgbaColor[256], out _, out _));
    }

    [Fact]
    public void 首色可空性相等比较及上下文隔离()
    {
        var fx = StyleExpression.Parse("performer.count > 0 && performer.color != #fff ? performer.color ?? #000 : #aaa", Color);
        Assert.Equal(new RgbaColor(170, 170, 170), fx.EvaluateColor([]));
        Assert.Equal(new RgbaColor(10, 20, 30, 40), fx.EvaluateColor([new(10, 20, 30, 40), RgbaColor.White]));
        Assert.Equal(new RgbaColor(170, 170, 170), fx.EvaluateColor([RgbaColor.White]));
        Assert.True(StyleExpression.Parse("true ? #fff : (performer.color ?? #000)", Color).UsesPerformer);
    }

    [Fact]
    public void 软色标羽化和显式色标保留顺序和端点()
    {
        RgbaColor a = new(255, 0, 0), b = new(0, 255, 0), c = new(0, 0, 255);
        var soft = StyleExpression.Parse("softStops(performer.colors ?? [#000])", Stops);
        Assert.Equal([new GradientStop(0, a), new(.5, b), new(1, c)], soft.EvaluateStops([a, b, c]).ToArray());
        var bands = StyleExpression.Parse("bandStops(performer.colors ?? [#000], 50%)", Stops);
        Assert.Equal([new GradientStop(0, a), new(.375, a), new(.625, b), new(1, b)], bands.EvaluateStops([a, b]).ToArray());
        var feather = StyleExpression.Parse("bandStops(performer.colors ?? [#000], 100%)", Stops);
        for (int n = 1; n <= 128; n++)
            Assert.True(new GradientSpec { Stops = feather.EvaluateStops(new RgbaColor[n]) }.IsValid);
        var explicitStops = StyleExpression.Parse("stops(0,#f00,.5,#0f0,.5,#00f,1,#00f)", Stops);
        Assert.Equal([new GradientStop(0, a), new(.5, b), new(.5, c), new(1, c)], explicitStops.EvaluateStops([]).ToArray());
        Assert.Equal(explicitStops.EvaluateStops([]), explicitStops.EvaluateStops([a]));
    }

    [Theory]
    [InlineData("hueShift", -25)]
    [InlineData("lighten", .3)]
    [InlineData("darken", .3)]
    [InlineData("setLightness", .4)]
    [InlineData("saturate", .8)]
    [InlineData("desaturate", .6)]
    [InlineData("alpha", .7)]
    [InlineData("scaleAlpha", 1.3)]
    public void 逐项广播与标量一致(string name, double amount)
    {
        string parameter = amount.ToString(System.Globalization.CultureInfo.InvariantCulture);
        var scalar = StyleExpression.Parse($"{name}(performer.color ?? #000, {parameter})", Color);
        var broadcast = StyleExpression.Parse($"(performer.colors ?? [#000]) |> {name}({parameter}) |> softStops", Stops);
        RgbaColor[] colors = [new(138, 20, 66, 32), new(90, 127, 140, 80)];
        var stops = broadcast.EvaluateStops(colors);
        for (int i = 0; i < colors.Length; i++)
            Assert.Equal(scalar.EvaluateColor([colors[i]]), stops[i].Color);
    }

    [Theory]
    [InlineData("luminance(#fff) == 1 && 1 != 2 ? contrastColor(#fff, #000, #fff) : #fff", "#000000")]
    [InlineData("first(contrastColor([#fff], #000, #fff))", "#000000")]
    [InlineData("mixAll([]) ?? #4567", "#44556677")]
    [InlineData("at([#000], 0/0) ?? #1234", "#11223344")]
    [InlineData("at([#000], -2) ?? #1234", "#11223344")]
    [InlineData("at([#000], 999999999999999999999) ?? #abcdef12", "#abcdef12")]
    [InlineData("at([#fff, #000], -1.9) ?? #444", "#000000")]
    [InlineData("mix([#fff], #000, 0) |> first", "#ffffff")]
    [InlineData("first(take([#000], -999)) ?? #fff", "#ffffff")]
    [InlineData("first([] ?? []) ?? mixAll([#0f0])", "#00ff00")]
    [InlineData("at([], 0) == performer.color ? #123 : #456", "#112233")]
    public void 集合数值辅助与透明度字面量(string source, string expected)
    {
        Assert.Equal(RgbaColor.Parse(expected), StyleExpression.Parse(source, Color).EvaluateColor([]));
    }

    [Theory]
    [InlineData("1 == true ? #fff : #000")]
    [InlineData("true < false ? #fff : #000")]
    [InlineData("(#fff + #fff)")]
    [InlineData("true ? #fff : []")]
    [InlineData("mix([#000], [#fff], .5) |> first")]
    [InlineData("alpha(#fff)")]
    [InlineData("stops(0,#fff,1)")]
    [InlineData("#fff |> (first)")]
    [InlineData("#fff |> luminance + 1 > 0 ? #fff : #000")]
    [InlineData(" ")]
    [InlineData("1 % 2")]
    public void 类型与语法错误安全返回诊断(string source)
    {
        Assert.False(StyleExpression.TryParse(source, Color, out _, out var diagnostics));
        Assert.Single(diagnostics);
    }

    [Fact]
    public void 精确源码相等性诊断范围与错误入口()
    {
        var fx = StyleExpression.Parse(" #fff ", Color);
        Assert.Equal(" #fff ", fx.Source);
        Assert.Equal(fx, StyleExpression.Parse(" #fff ", Color));
        Assert.NotEqual(fx, StyleExpression.Parse("#fff", Color));
        Assert.False(fx.TryEvaluateStops([], out _, out var diagnostics));
        Assert.Equal("ResultKindMismatch", Assert.Single(diagnostics).Code);
        var error = Assert.Single(Assert.Throws<StyleExpressionException>(() =>
            StyleExpression.Parse("  alpha(performer.color, 1)", Color)).Diagnostics);
        Assert.Equal((8, 15), (error.Offset, error.Length));
        Assert.False(StyleExpression.Parse("alpha(#fff, 1/0)", Color).TryEvaluateColor([], out _, out diagnostics));
        Assert.Equal("NonFiniteNumber", Assert.Single(diagnostics).Code);
    }
}
