using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

/// <summary>歌曲字段使用稳定标识引用，允许修改显示名。</summary>
public sealed record SongFieldDto(string Id, string Name, string Value);

/// <summary>堆叠方向、主轴和交叉轴对齐及逻辑像素间距。</summary>
public sealed record StackLayoutSpecDto(string Direction, string MainAlign, string CrossAlign, double GapPx, double PaddingPx);

/// <summary>起止时间只在自定义区间生效。偏移是有符号的 Int64 微秒字符串。</summary>
public sealed record TextBlockTimingDto(string Mode, string StartUs, string EndUs, string StartOffsetUs, string EndOffsetUs);

/// <summary>当前修订解析出的时间范围，无可显示区间时附带原因。</summary>
public sealed record TextBlockRangeDto(string StartUs, string EndUs, string? Warning);

/// <summary>草稿预览使用与渲染相同的无偏移基准。</summary>
public sealed record TextBlockTimingDefaultsDto(TextBlockRangeDto BeforeFirstVisible, TextBlockRangeDto BeforeFirstSung,
    TextBlockRangeDto FullDuration, TextBlockRangeDto AfterLastSung);

/// <summary>按当前画布高度生成的内置模板，供新建草稿预览。</summary>
public sealed record TextBlockPresetStylesDto(CanonicalStyleDto Intro, CanonicalStyleDto Corner,
    CanonicalStyleDto Credits, CanonicalStyleDto Blank);

/// <summary>字段引用或单行常量文本，及该片段的静态外观覆写。</summary>
public sealed record TextBlockSpanDto(string Id, string? FieldId, string? Text, StyleChangeDto[] Style);

/// <summary>按顺序组成一行的片段。</summary>
public sealed record TextBlockRowDto(string Id, bool HideWhenEmpty, double SpaceAfterPx, TextBlockSpanDto[] Spans, StyleChangeDto[] Style);

/// <summary>独立于源歌词的多行文本块。Style 是所属节点的本层手动覆写。</summary>
public sealed record SceneTextBlockDto(bool Enabled, TextBlockTimingDto Timing, StackLayoutSpecDto Layout, TextBlockRowDto[] Rows, StyleChangeDto[] Style);

/// <summary>文本叶节点的完整编辑值。InitialPreset 仅在新建时可选，同一次操作绑定内置模板。</summary>
public sealed record TextBlockEditDto(string Id, string Name,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ParentId,
    ProjectOrchestrationPlacementDto Placement, ProjectOrchestrationReferenceRectDto ReferenceRect, SceneTextBlockDto TextBlock,
    string? InitialPreset = null);

/// <summary>一次性替换字段表并新增或更新给定文本块，不删除未指定节点。</summary>
public sealed record SetTextBlocksCommandDto(SongFieldDto[] SongFields, TextBlockEditDto[] Blocks)
    : ProjectCommandDto("orchestration.setTextBlocks");

/// <summary>对普通组或堆叠组设置排列方式，显式 null 恢复普通组。</summary>
public sealed record SetStackCommandDto(string ContainerId, StackLayoutSpecDto? Stack) : ProjectCommandDto("orchestration.setStack");
