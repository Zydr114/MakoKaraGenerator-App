using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting;

/// <summary>源时间状态；不将导入或估算假装为人工确认。</summary>
public enum SourceTimingStatus
{
    /// <summary>无时间。</summary>
    Missing,
    /// <summary>外部导入。</summary>
    Imported,
    /// <summary>自动估算。</summary>
    Estimated,
    /// <summary>人工修改。</summary>
    Edited,
    /// <summary>人工确认。</summary>
    Confirmed,
    /// <summary>非法，不能用于效果执行。</summary>
    Invalid,
}

/// <summary>工程演唱者的只读身份、名称、分色与源序号。</summary>
public sealed record SourcePerformer(PerformerId Id, string Name, ColorRgba Color, int SourceOrder)
{
    /// <summary>稳定的工程身份。</summary>
    public PerformerId Id { get; init => field = ValidId(value); } = ValidId(Id);
    /// <summary>工程显示名。</summary>
    public string Name { get; init => field = ValidName(value); } = ValidName(Name);
    /// <summary>工程表中的零基序号。</summary>
    public int SourceOrder { get; init => field = ValidOrder(value); } = ValidOrder(SourceOrder);

    private static PerformerId ValidId(PerformerId id) =>
        id.IsValid ? id : throw new ArgumentException("演唱者身份无效。", nameof(id));

    private static string ValidName(string name)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        return name;
    }

    private static int ValidOrder(int order)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(order);
        return order;
    }
}

/// <summary>只读源分支，不返回 Core 对象或展示容器。</summary>
/// <param name="Id">真实源身份。</param><param name="Name">源名称。</param>
/// <param name="Role">稳定角色名称，不是场景节点类型。</param><param name="SourceOrder">分支源序号。</param>
/// <param name="LineIds">原始源顺序。</param>
public sealed record SourceBranch(BranchId Id, string Name, string Role, int SourceOrder, ImmutableArray<LineId> LineIds)
{
    /// <summary>继承解析后的演唱者，保留标注顺序。</summary>
    public ImmutableArray<PerformerId> PerformerIds { get; init => field = value.IsDefault ? [] : value; } = [];
    /// <summary>与每个演唱者一一对应的分色。</summary>
    public ImmutableArray<ColorRgba> PerformerColors { get; init => field = value.IsDefault ? [] : value; } = [];
    /// <summary>本层有显式标注，包括显式空列表。</summary>
    public bool HasExplicitPerformers { get; init; }
    /// <summary>解析后至少有一位演唱者。</summary>
    public bool HasPerformers => !PerformerIds.IsDefaultOrEmpty;
    /// <summary>解析后有多位演唱者。</summary>
    public bool IsChorus => PerformerIds.Length > 1;
}

/// <summary>只读源行；TimeRange 管可见区间，不代替元素演唱时间。</summary>
/// <param name="Id">源行。</param><param name="BranchId">源分支。</param><param name="Text">源文字。</param>
/// <param name="TimeRange">原行区间；缺失为空。</param><param name="TimingStatus">源状态。</param>
/// <param name="SourceOrder">所在分支内序号。</param><param name="TokenIds">源元素順序。</param>
/// <param name="RubyIds">真实注音顺序。</param>
public sealed record SourceLine(LineId Id, BranchId BranchId, string Text, TimeRange? TimeRange,
    SourceTimingStatus TimingStatus, int SourceOrder, ImmutableArray<TokenId> TokenIds, ImmutableArray<RubyId> RubyIds)
{
    /// <summary>继承解析后的演唱者，保留标注顺序。</summary>
    public ImmutableArray<PerformerId> PerformerIds { get; init => field = value.IsDefault ? [] : value; } = [];
    /// <summary>与每个演唱者一一对应的分色。</summary>
    public ImmutableArray<ColorRgba> PerformerColors { get; init => field = value.IsDefault ? [] : value; } = [];
    /// <summary>本层有显式标注，包括显式空列表。</summary>
    public bool HasExplicitPerformers { get; init; }
    /// <summary>解析后至少有一位演唱者。</summary>
    public bool HasPerformers => !PerformerIds.IsDefaultOrEmpty;
    /// <summary>解析后有多位演唱者。</summary>
    public bool IsChorus => PerformerIds.Length > 1;
}

/// <summary>只读源元素，包括参与文字效果的内联前奏字词。</summary>
/// <param name="Id">源元素。</param><param name="BranchId">所属分支。</param><param name="LineId">所属源行。</param>
/// <param name="Text">原文本。</param><param name="TimeRange">源区间；缺失为空。</param>
/// <param name="TimingStatus">源状态。</param><param name="SourceOrder">所在行内序号。</param>
public sealed record SourceToken(TokenId Id, BranchId BranchId, LineId LineId, string Text,
    TimeRange? TimeRange, SourceTimingStatus TimingStatus, int SourceOrder)
{
    /// <summary>继承解析后的演唱者，保留标注顺序。</summary>
    public ImmutableArray<PerformerId> PerformerIds { get; init => field = value.IsDefault ? [] : value; } = [];
    /// <summary>与每个演唱者一一对应的分色。</summary>
    public ImmutableArray<ColorRgba> PerformerColors { get; init => field = value.IsDefault ? [] : value; } = [];
    /// <summary>本层有显式标注，包括显式空列表。</summary>
    public bool HasExplicitPerformers { get; init; }
    /// <summary>解析后至少有一位演唱者。</summary>
    public bool HasPerformers => !PerformerIds.IsDefaultOrEmpty;
    /// <summary>解析后有多位演唱者。</summary>
    public bool IsChorus => PerformerIds.Length > 1;
}

/// <summary>只读注音组；片段保留独立源时间，组不新增演唱事件。</summary>
/// <param name="Id">真实注音身份。</param><param name="LineId">所属源行。</param>
/// <param name="BaseTokenId">基础元素。</param><param name="Text">注音原文。</param>
/// <param name="Language">可选语言标签。</param>
public sealed record SourceRuby(RubyId Id, LineId LineId, TokenId BaseTokenId, string Text, string? Language)
{
    /// <summary>注音片段的只读时间投影，顺序与源注音一致。</summary>
    public ImmutableArray<SourceRubySegment> Segments { get; init; } = [];
}

/// <summary>注音片段的只读脚本投影；不暴露 Core 对象。</summary>
public sealed record SourceRubySegment(string Id, string Text, TimeRange? TimeRange, SourceTimingStatus TimingStatus);

/// <summary>只读完整源目录；不随实例输出绑定裁剪或以当前可见文字代替历史来源。</summary>
public sealed class ContentCatalog
{
    private readonly Dictionary<TokenId, SourceToken> _tokens = [];
    private readonly Dictionary<LineId, SourceLine> _lines = [];
    private readonly Dictionary<BranchId, SourceBranch> _branches = [];
    private readonly Dictionary<RubyId, SourceRuby> _ruby = [];

    private readonly Dictionary<PerformerId, SourcePerformer> _performers = [];
    private readonly PerformerTargetIndex<LineId> _performerLines;
    private readonly PerformerTargetIndex<TokenId> _performerTokens;

    /// <summary>建立固定目录；重复身份、丢失关联、乱序或非法区间拒绝，不修正源数据。</summary>
    public ContentCatalog(ImmutableArray<SourceBranch> branches, ImmutableArray<SourceLine> lines,
        ImmutableArray<SourceToken> tokens, ImmutableArray<SourceRuby> ruby)
        : this(branches, lines, tokens, ruby, []) { }

    /// <summary>建立含工程演唱者表和已解析分色的固定目录。</summary>
    public ContentCatalog(ImmutableArray<SourceBranch> branches, ImmutableArray<SourceLine> lines,
        ImmutableArray<SourceToken> tokens, ImmutableArray<SourceRuby> ruby, ImmutableArray<SourcePerformer> performers)
    {
        if (branches.IsDefault || lines.IsDefault || tokens.IsDefault || ruby.IsDefault || performers.IsDefault)
            throw new ArgumentException("源目录需要明确的不可变集合。");
        Branches = branches; Lines = lines; Tokens = tokens; Ruby = ruby; Performers = performers;
        foreach (var item in branches) _branches.Add(item.Id, item);
        foreach (var item in lines) _lines.Add(item.Id, item);
        foreach (var item in tokens) _tokens.Add(item.Id, item);
        foreach (var item in ruby) _ruby.Add(item.Id, item);
        Validate();
        _performerLines = PerformerTargetIndex<LineId>.Create(lines, static line => line.Id, static line => line.PerformerIds);
        _performerTokens = PerformerTargetIndex<TokenId>.Create(tokens, static token => token.Id, static token => token.PerformerIds);
    }
    /// <summary>按工程顺序排列的演唱者表。</summary>
    public ImmutableArray<SourcePerformer> Performers { get; }
    /// <summary>读取指定演唱者。</summary>
    public SourcePerformer GetPerformer(PerformerId id) => _performers[id];
    /// <summary>按稳定身份查询工程演唱者。</summary>
    public bool TryGetPerformer(PerformerId id, out SourcePerformer? performer) => _performers.TryGetValue(id, out performer);

    /// <summary>源分支順序。</summary>
    public ImmutableArray<SourceBranch> Branches { get; }
    /// <summary>先分支再源行順序。</summary>
    public ImmutableArray<SourceLine> Lines { get; }
    /// <summary>先分支、源行，再行内元素顺序。</summary>
    public ImmutableArray<SourceToken> Tokens { get; }
    /// <summary>真实注音集合。</summary>
    public ImmutableArray<SourceRuby> Ruby { get; }
    /// <summary>读取源元素；目标丢失抛具名 KeyNotFoundException。</summary>
    public SourceToken GetToken(TokenId id) => _tokens.TryGetValue(id, out var item)
        ? item : throw new KeyNotFoundException("源元素不存在：" + id.Value);
    /// <summary>查询源元素，不伪造缺失目标。</summary>
    public bool TryGetToken(TokenId id, out SourceToken? token) => _tokens.TryGetValue(id, out token);
    /// <summary>读取源行。</summary>
    public SourceLine GetLine(LineId id) => _lines.TryGetValue(id, out var item)
        ? item : throw new KeyNotFoundException("源行不存在：" + id.Value);
    /// <summary>读取分支。</summary>
    public SourceBranch GetBranch(BranchId id) => _branches.TryGetValue(id, out var item)
        ? item : throw new KeyNotFoundException("源分支不存在：" + id.Value);
    /// <summary>读取注音。</summary>
    public SourceRuby GetRuby(RubyId id) => _ruby.TryGetValue(id, out var item)
        ? item : throw new KeyNotFoundException("注音不存在：" + id.Value);
    internal string? ClusterSource(LineId line, RubyId? ruby) => ruby is { } id
        ? _ruby.TryGetValue(id, out var run) && run.LineId == line ? run.Text : null
        : _lines.GetValueOrDefault(line)?.Text;

    /// <summary>读取字词解析后的演唱者身份。</summary>
    public ImmutableArray<PerformerId> GetPerformerIds(TokenId id) => GetToken(id).PerformerIds;
    /// <summary>读取字词解析后的演唱者颜色。</summary>
    public ImmutableArray<ColorRgba> GetPerformerColors(TokenId id) => GetToken(id).PerformerColors;
    /// <summary>读取行解析后的演唱者身份。</summary>
    public ImmutableArray<PerformerId> GetPerformerIds(LineId id) => GetLine(id).PerformerIds;
    /// <summary>读取行解析后的演唱者颜色。</summary>
    public ImmutableArray<ColorRgba> GetPerformerColors(LineId id) => GetLine(id).PerformerColors;
    /// <summary>读取分支解析后的演唱者身份。</summary>
    public ImmutableArray<PerformerId> GetPerformerIds(BranchId id) => GetBranch(id).PerformerIds;
    /// <summary>读取分支解析后的演唱者颜色。</summary>
    public ImmutableArray<ColorRgba> GetPerformerColors(BranchId id) => GetBranch(id).PerformerColors;
    /// <summary>按源顺序读取该演唱者的行。</summary>
    public ImmutableArray<LineId> FindLinesByPerformer(PerformerId id) => _performerLines.Find(id);
    /// <summary>检查指定行是否含该演唱者。</summary>
    public bool HasPerformer(LineId lineId, PerformerId performerId) => _performerLines.Has(lineId, performerId);
    /// <summary>比较两个行解析后的演唱者身份与顺序。</summary>
    public bool SamePerformers(LineId a, LineId b) => _performerLines.Same(a, b);
    /// <summary>按源顺序读取该演唱者的字词。</summary>
    public ImmutableArray<TokenId> FindTokensByPerformer(PerformerId id) => _performerTokens.Find(id);
    /// <summary>检查指定字词是否含该演唱者。</summary>
    public bool HasPerformer(TokenId tokenId, PerformerId performerId) => _performerTokens.Has(tokenId, performerId);
    /// <summary>比较两个字词解析后的演唱者身份与顺序。</summary>
    public bool SamePerformers(TokenId a, TokenId b) => _performerTokens.Same(a, b);
    /// <summary>按明确的 ordinal 规则查询，不使用系统区域或模糊匹配。</summary>
    public ImmutableArray<SourceToken> FindTokens(string text, StringComparison comparison = StringComparison.Ordinal)
    {
        ArgumentNullException.ThrowIfNull(text);
        if (comparison is not (StringComparison.Ordinal or StringComparison.OrdinalIgnoreCase))
            throw new ArgumentOutOfRangeException(nameof(comparison), "只允许明确的 ordinal 文本比较。");
        return [.. Tokens.Where(token => token.Text.Equals(text, comparison))];
    }

    private void Validate()
    {
        for (int i = 0; i < Performers.Length; i++)
        {
            var performer = Performers[i];
            if (performer is null || !performer.Id.IsValid || string.IsNullOrWhiteSpace(performer.Name)
                || performer.SourceOrder != i || !_performers.TryAdd(performer.Id, performer))
                throw new ArgumentException("演唱者身份、名称或源顺序无效。");
        }
        HashSet<PerformerId> seen = [];
        int linesSeen = 0, tokensSeen = 0, rubySeen = 0;
        HashSet<string> segmentIds = new(StringComparer.Ordinal);
        for (int index = 0; index < Branches.Length; index++)
        {
            var branch = Branches[index];
            if (!branch.Id.IsValid || branch.SourceOrder != index || branch.LineIds.IsDefault)
                throw new ArgumentException("分支身份或源顺序无效。");
            ValidatePerformers(branch.PerformerIds, branch.PerformerColors, seen);
            for (int lineIndex = 0; lineIndex < branch.LineIds.Length; lineIndex++)
            {
                SourceLine line = GetLine(branch.LineIds[lineIndex]);
                if (!line.Id.IsValid || line.BranchId != branch.Id || line.SourceOrder != lineIndex
                    || line.TokenIds.IsDefault || line.RubyIds.IsDefault || linesSeen >= Lines.Length || Lines[linesSeen++] != line)
                    throw new ArgumentException("源行关联或顺序无效。");
                ValidatePerformers(line.PerformerIds, line.PerformerColors, seen);
                ValidateTime(line.TimeRange, line.TimingStatus);
                for (int tokenIndex = 0; tokenIndex < line.TokenIds.Length; tokenIndex++)
                {
                    SourceToken token = GetToken(line.TokenIds[tokenIndex]);
                    if (!token.Id.IsValid || token.BranchId != branch.Id || token.LineId != line.Id
                        || token.SourceOrder != tokenIndex || tokensSeen >= Tokens.Length || Tokens[tokensSeen++] != token)
                        throw new ArgumentException("源元素关联或顺序无效。");
                    ValidatePerformers(token.PerformerIds, token.PerformerColors, seen);
                    ValidateTime(token.TimeRange, token.TimingStatus);
                }
                foreach (RubyId id in line.RubyIds)
                {
                    SourceRuby item = GetRuby(id);
                    if (!id.IsValid || item.LineId != line.Id || !line.TokenIds.Contains(item.BaseTokenId)
                        || rubySeen >= Ruby.Length || Ruby[rubySeen++] != item) throw new ArgumentException("注音关联或顺序无效。");
                    foreach (SourceRubySegment segment in item.Segments)
                    {
                        if (string.IsNullOrWhiteSpace(segment.Id) || !segmentIds.Add(segment.Id)
                            || string.IsNullOrEmpty(segment.Text))
                            throw new ArgumentException("注音片段身份或文本无效。");
                        ValidateTime(segment.TimeRange, segment.TimingStatus);
                    }
                }
            }
        }
        if (linesSeen != Lines.Length || tokensSeen != Tokens.Length || rubySeen != Ruby.Length)
            throw new ArgumentException("源目录含未归属对象。");
    }
    private void ValidatePerformers(ImmutableArray<PerformerId> ids, ImmutableArray<ColorRgba> colors, HashSet<PerformerId> seen)
    {
        if (ids.IsDefault || colors.IsDefault || ids.Length != colors.Length)
            throw new ArgumentException("演唱者身份与颜色数量不一致。");
        seen.Clear();
        for (int i = 0; i < ids.Length; i++)
            if (!seen.Add(ids[i]) || !_performers.TryGetValue(ids[i], out var performer) || performer.Color != colors[i])
                throw new ArgumentException("演唱者身份重复、缺失或与工程颜色不一致。");
    }

    private static void ValidateTime(TimeRange? range, SourceTimingStatus status)
    {
        if (!Enum.IsDefined(status) || status == SourceTimingStatus.Invalid
            || (status == SourceTimingStatus.Missing ? range is not null : range is not { IsValid: true }))
            throw new ArgumentException("源时间和状态不一致，不修正数据。");
    }
}
