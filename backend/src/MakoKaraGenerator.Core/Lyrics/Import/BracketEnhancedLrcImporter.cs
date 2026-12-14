using System.Text;

namespace MakoKaraGenerator.Core.Lyrics.Import;

/// <summary>使用方括号包围逐字时间标签的增强 LRC 变体。</summary>
public sealed class BracketEnhancedLrcImporter : EnhancedLrcImporter
{
    private static readonly EnhancedLrcOptions BracketOptions = new() { TagOpen = '[', TagClose = ']' };

    /// <summary>导入器标识。</summary>
    public new const string IdValue = "lrc.enhanced.bracket";

    /// <summary>创建方括号时间标签导入器。</summary>
    public BracketEnhancedLrcImporter() : base(wordOptions: BracketOptions) { }

    /// <inheritdoc/>
    public override string Id => IdValue;
    /// <inheritdoc/>
    public override string DisplayName => "增强 LRC（方括号逐字时间）";
    /// <inheritdoc/>
    public override string SourceFormat => "增强 LRC 方括号逐字时间标签 [mm:ss.xx] 或 [mm:ss:cc]";

    /// <inheritdoc/>
    public override bool CanImport(string fileName, ReadOnlySpan<byte> header) =>
        LooksLikeInlineBracketTag(header);

    /// <inheritdoc/>
    public override string MatchReason(string fileName, ReadOnlySpan<byte> header) =>
        LooksLikeInlineBracketTag(header)
            ? "文件含行内方括号逐字时间标签，按方括号增强 LRC 导入"
            : "扩展名为 .elrc，按方括号增强 LRC 导入";

    /// <inheritdoc/>
    public override LyricsImportResult Import(Stream input, LyricsImportContext context)
    {
        ArgumentNullException.ThrowIfNull(input);
        ArgumentNullException.ThrowIfNull(context);
        LyricsTextInfo decoded = LyricsTextDecoder.Decode(input, context.EncodingOverride);
        string[] rows = decoded.Text.ReplaceLineEndings("\n").Split('\n');
        for (int row = 0; row < rows.Length; row++)
        {
            int firstClose = rows[row].IndexOf(']');
            if (firstClose < 0) continue;
            if (!Lrc.LrcTimeTagParser.TryParse(rows[row].AsSpan(1, firstClose - 1), out long lineStartUs)) continue;
            StringBuilder rewritten = new(rows[row].Length + 8);
            rewritten.Append(rows[row], 0, firstClose + 1);
            _ = lineStartUs;
            rewritten.Append('<').Append(rows[row].AsSpan(1, firstClose - 1)).Append('>');
            int cursor = firstClose + 1;
            while (cursor < rows[row].Length)
            {
                int open = rows[row].IndexOf('[', cursor);
                if (open < 0) { rewritten.Append(rows[row], cursor, rows[row].Length - cursor); break; }
                rewritten.Append(rows[row], cursor, open - cursor);
                int close = rows[row].IndexOf(']', open + 1);
                if (close < 0) { rewritten.Append(rows[row][open..]); break; }
                if (Lrc.LrcTimeTagParser.TryParse(rows[row].AsSpan(open + 1, close - open - 1), out _))
                    rewritten.Append('<').Append(rows[row].AsSpan(open + 1, close - open - 1)).Append('>');
                else rewritten.Append(rows[row], open, close - open + 1);
                cursor = close + 1;
            }
            rows[row] = rewritten.ToString();
        }

        byte[] transformed = Encoding.UTF8.GetBytes(string.Join(decoded.NewLineKind switch
        {
            LyricsNewLineKind.CarriageReturnLineFeed => "\r\n",
            LyricsNewLineKind.CarriageReturn => "\r",
            _ => "\n",
        }, rows));
        LyricsImportResult result = new EnhancedLrcImporter().Import(new MemoryStream(transformed), context with { EncodingOverride = Encoding.UTF8 });
        return new LyricsImportResult(result.Document, result.Report with { ImporterId = Id, ImporterName = DisplayName,
            SourceFormat = SourceFormat, EncodingName = decoded.EncodingName,
            HadByteOrderMark = decoded.HadByteOrderMark, NewLineKind = decoded.NewLineKind });
    }

    private static bool LooksLikeInlineBracketTag(ReadOnlySpan<byte> header)
    {
        for (int i = 0; i < header.Length; i++)
        {
            if (header[i] != (byte)'[') continue;
            int close = header[(i + 1)..].IndexOf((byte)']');
            if (close < 0) continue;
            ReadOnlySpan<byte> tag = header.Slice(i + 1, close);
            if (tag.IndexOf((byte)':') < 0) continue;

            int lineStart = i;
            while (lineStart > 0 && header[lineStart - 1] is not (byte)'\n' and not (byte)'\r') lineStart--;
            ReadOnlySpan<byte> beforeTag = header[lineStart..i];
            if (beforeTag.IndexOf((byte)']') >= 0 && ContainsLyricByte(beforeTag)) return true;
            i += close;
        }

        return false;
    }

    private static bool ContainsLyricByte(ReadOnlySpan<byte> text)
    {
        foreach (byte value in text)
            if (value is not (byte)' ' and not (byte)'\t' and not (byte)'[' and not (byte)']') return true;
        return false;
    }
}
