using System.Collections.Immutable;
using System.Runtime.ExceptionServices;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>可与 IPureKaraokeEffect 一起实现的静态排版入口。所有实例完成声明后才计算基础几何。</summary>
public interface ITokenTypographyEffect
{
    /// <summary>为属于本实例的歌词元素指定字体族或字号。需要 token.typography 权限。</summary>
    void ConfigureTypography(TypographyContext source, TypographyOutput output);
}

/// <summary>本次排版的固定输入，没有时间或几何查询。</summary>
public sealed class TypographyContext
{
    internal TypographyContext(ImmutableArray<SourceToken> tokens, ParameterValues parameters, ulong seed)
    {
        Tokens = tokens; Parameters = parameters; Seed = seed;
    }

    internal ResourceCatalog Fonts { get; init; } = ResourceCatalog.Empty;
    /// <summary>按本包字体逻辑路径与集合索引取得字面。需要 resources.fontHandle。</summary>
    public FontHandle GetFont(string assetId, int faceIndex = 0) => Fonts.GetFont(assetId, faceIndex);

    /// <summary>当前绑定内可写的源歌词元素，保持源顺序。</summary>
    public ImmutableArray<SourceToken> Tokens { get; }
    /// <summary>当前控制器的固定参数。</summary>
    public ParameterValues Parameters { get; }
    /// <summary>固定实例种子。</summary>
    public ulong Seed { get; }
}

internal sealed record TokenTypography(string? FontFamilyName, float? FontSizePx);

/// <summary>仅在 ConfigureTypography 调用期间有效的稀疏排版声明。</summary>
public sealed class TypographyOutput
{
    private readonly HashSet<TokenId> _allowed;
    private readonly Dictionary<TokenId, TokenTypography> _writes = [];
    private ExceptionDispatchInfo? _failure;
    private bool _closed;

    private readonly ResourceCatalog _fonts;

    internal TypographyOutput(TypographyContext source)
    {
        _allowed = [.. source.Tokens.Select(token => token.Id)];
        _fonts = source.Fonts;
    }

    /// <summary>按本包精确字体声明静态排版。需要 token.typography 和 resources.fontHandle。</summary>
    public void SetFont(TokenId tokenId, FontHandle font, float? fontSizePx = null)
    {
        ArgumentNullException.ThrowIfNull(font);
        SetCore(tokenId, null, fontSizePx, font);
    }

    /// <summary>按属性写入，省略项继承，重复指定同一属性时最后一次生效。字号以画布像素计。</summary>
    public void Set(TokenId tokenId, string? fontFamilyName = null, float? fontSizePx = null)
        => SetCore(tokenId, fontFamilyName, fontSizePx, null);

    private void SetCore(TokenId tokenId, string? fontFamilyName, float? fontSizePx, FontHandle? font)
    {
        RequireOpen();
        try
        {
            if (!_allowed.Contains(tokenId))
                throw new EffectOutputException("TargetOutsideBinding", "歌词元素不在本实例的排版范围内。");
            if (font is not null) fontFamilyName = _fonts.ResolveFont(font);
            else if (fontFamilyName is not null) ValidateFamily(fontFamilyName);
            if (fontFamilyName is null && fontSizePx is null)
                throw new EffectOutputException("InvalidTypography", "排版声明至少要指定字体或字号。");
            if (fontSizePx is { } size && (!float.IsFinite(size) || size <= 0))
                throw new EffectOutputException("InvalidFontSize", "字号必须是有限正数。");
            var previous = _writes.GetValueOrDefault(tokenId);
            _writes[tokenId] = new(fontFamilyName ?? previous?.FontFamilyName, fontSizePx ?? previous?.FontSizePx);
        }
        catch (Exception error) { _failure = ExceptionDispatchInfo.Capture(error); throw; }
    }

    internal static void ValidateFamily(string family)
    {
        if (family is null || family.Length > 256 || string.IsNullOrWhiteSpace(family) || family.Any(char.IsControl))
            throw new EffectOutputException("InvalidFontFamily", "字体族必须为非空名称，最长 256 个 UTF-16 单元，不含控制字符。");
    }

    private void RequireOpen()
    {
        if (_closed) throw new EffectOutputException("InvalidOutputStage", "排版输出句柄已离开声明阶段。");
        _failure?.Throw();
    }

    internal ImmutableDictionary<TokenId, TokenTypography> Complete()
    {
        RequireOpen(); _closed = true;
        return _writes.ToImmutableDictionary();
    }

    internal void Invalidate() { _closed = true; _writes.Clear(); }
}

/// <summary>字簇静态排版使用的字体请求、实际字体和画布字号，逐帧替换不会修改它们。</summary>
public sealed record ClusterTypography(string? FontFamilyName, string ResolvedFamilyName, float FontSizePx,
    int FontWeight, bool IsBold, bool IsItalic);

public readonly partial struct TextFrame
{
    /// <summary>查询静态排版。超出绑定范围或没有真实字体的单元返回空。需要 typography.read 权限。</summary>
    public ClusterTypography? GetTypography(TextClusterTarget target)
    {
        ArgumentNullException.ThrowIfNull(target);
        if (!Source.HasCapability(CapabilityNames.TypographyRead))
            throw new EffectOutputException("UndeclaredCapability", "包未声明 typography.read。");
        return GeometryIndex.Cluster(target)?.Typography;
    }
}

public sealed partial class TextOutput
{
    // 以本帧可写字簇数为上界，重复改写同一目标只保留最终字体。
    private readonly Dictionary<TextClusterTarget, int>? _fontWrites;

    /// <summary>仅在本帧原字位替换独立底字字簇字体，保持静态字号与基线。需要 cluster.font 权限。</summary>
    public void SetFontFamily(TextClusterTarget target, string fontFamilyName)
        => SetFontCore(target, fontFamilyName, null);

    /// <summary>用指定包内字面在当前字位绘制独立底字。需要 cluster.font 和 resources.fontHandle。</summary>
    public void SetFont(TextClusterTarget target, FontHandle font)
    {
        ArgumentNullException.ThrowIfNull(font);
        SetFontCore(target, null, font);
    }

    private void SetFontCore(TextClusterTarget target, string? fontFamilyName, FontHandle? font)
    {
        RequireOpen();
        try
        {
            ArgumentNullException.ThrowIfNull(target);
            var cluster = new TextTarget.Cluster(target);
            Require(cluster, CapabilityNames.ClusterFont);
            RequireIndependentStyle(cluster);
            if (_fontWrites is null || !_fontWrites.TryGetValue(target, out var index))
                throw new EffectOutputException("PropertyTargetUnsupported", "仅可对真实底字字簇替换字体。");
            if (font is not null)
            {
                Require(cluster, CapabilityNames.FontHandle);
                fontFamilyName = _resources.ResolveFont(font);
            }
            else TypographyOutput.ValidateFamily(fontFamilyName!);
            var write = new TextWrite.FontFamily(cluster, fontFamilyName!);
            if (index < 0)
            {
                _fontWrites[target] = _writes.Count;
                _writes.Add(write);
            }
            else _writes[index] = write;
        }
        catch (Exception error) { _transientStyleFailure ??= ExceptionDispatchInfo.Capture(error); throw; }
    }
}

public abstract partial record TextWrite
{
    // 仅用于在实际装载上记录静态声明冲突。帧内的 TextOutput 不能生成这类写入。
    internal sealed record TypographyDeclaration(TextTarget.Base Base, string? FontFamilyName, float? FontSizePx)
        : TextWrite(Base);

    /// <summary>保留静态几何的底字字簇换字体请求。</summary>
    public sealed record FontFamily : TextWrite
    {
        internal FontFamily(TextTarget.Cluster target, string familyName) : base(target) => FamilyName = familyName;
        /// <summary>本帧请求的字体族名。</summary>
        public string FamilyName { get; }
    }
}
