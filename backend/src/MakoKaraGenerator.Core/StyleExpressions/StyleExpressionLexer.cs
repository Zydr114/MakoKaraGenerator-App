using System.Globalization;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Core.StyleExpressions;

/// <summary>按需读取一个词法单元，数值与颜色只在编译期间解码一次。</summary>
internal sealed class StyleExpressionLexer(string source)
{
    private int _position;

    internal Token Next()
    {
        while (_position < source.Length && char.IsWhiteSpace(source[_position])) _position++;
        int start = _position;
        if (start == source.Length) return new(TokenKind.End, "", new(start, 0));
        char first = source[_position++];
        if (first == '#')
        {
            while (_position < source.Length && !IsDelimiter(source[_position])) _position++;
            var token = Make(TokenKind.Color, start);
            var digits = token.Text.AsSpan(1);
            if (digits.Length is 3 or 4)
            {
                Span<char> expanded = stackalloc char[digits.Length * 2];
                for (int i = 0; i < digits.Length; i++)
                {
                    expanded[2 * i] = digits[i];
                    expanded[2 * i + 1] = digits[i];
                }
                digits = expanded.ToString();
            }

            if (digits.Length is not (6 or 8) || !AllHex(digits) || !RgbaColor.TryParse(digits.ToString(), out var color))
                throw token.Range.Error("InvalidColorLiteral", "颜色必须写成 #RGB、#RGBA、#RRGGBB 或 #RRGGBBAA。");
            return token with { Value = color };
        }

        if (char.IsAsciiDigit(first) || first == '.' && HasDigit())
        {
            while (HasDigit()) _position++;
            if (first != '.' && _position < source.Length && source[_position] == '.')
            {
                _position++;
                while (HasDigit()) _position++;
            }
            var digits = source.AsSpan(start, _position - start);
            bool percent = _position < source.Length && source[_position] == '%';
            if (percent) _position++;
            var token = Make(TokenKind.Number, start);
            if (!double.TryParse(digits, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out double number)
                || !double.IsFinite(number))
                throw token.Range.Error("InvalidNumberLiteral", "数字字面量必须为有限数。");
            return token with { Value = percent ? number / 100 : number };
        }

        if (char.IsAsciiLetter(first) || first == '_')
        {
            while (_position < source.Length && (char.IsAsciiLetterOrDigit(source[_position]) || source[_position] == '_'))
                _position++;
            return Make(TokenKind.Identifier, start);
        }

        if (_position < source.Length && source.AsSpan(start, 2) is "||" or "&&" or "==" or "!=" or "<=" or ">=" or "??" or "|>")
        {
            _position++;
            return Make(TokenKind.Symbol, start);
        }
        if ("?:<>+-*/!()[],.".Contains(first, StringComparison.Ordinal)) return Make(TokenKind.Symbol, start);
        throw new SourceRange(start, 1).Error("UnexpectedToken", $"无法识别字符“{first}”。");
    }

    private bool HasDigit() => _position < source.Length && char.IsAsciiDigit(source[_position]);
    private Token Make(TokenKind kind, int start) => new(kind, source[start.._position], new(start, _position - start));
    private static bool IsDelimiter(char c) => char.IsWhiteSpace(c) || "?:<>+-*/!()[],=&|".Contains(c, StringComparison.Ordinal);
    private static bool AllHex(ReadOnlySpan<char> digits)
    {
        foreach (char c in digits)
            if (!char.IsAsciiHexDigit(c)) return false;
        return true;
    }
}
