using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Core.Persistence;

internal sealed record SongFieldDto(string Id, string Name, string Value);

internal sealed class StackLayoutDto
{
    public required string Direction { get; init; }
    public required string MainAlign { get; init; }
    public required string CrossAlign { get; init; }
    public required double GapPx { get; init; }
    public required double PaddingPx { get; init; }
}

internal sealed class TextBlockTimingDto
{
    public required string Mode { get; init; }
    public required long StartUs { get; init; }
    public required long EndUs { get; init; }
    public required long StartOffsetUs { get; init; }
    public required long EndOffsetUs { get; init; }
}

internal sealed class SceneTextBlockDto
{
    public required bool Enabled { get; init; }
    public required TextBlockTimingDto Timing { get; init; }
    public required StackLayoutDto Layout { get; init; }
    public LyricStyleOverrideDto? StyleOverride { get; init; }
    public required List<TextBlockRowDto> Rows { get; init; }
}

internal sealed class TextBlockRowDto
{
    public required string Id { get; init; }
    public required bool HideWhenEmpty { get; init; }
    public required double SpaceAfterPx { get; init; }
    public LyricStyleOverrideDto? StyleOverride { get; init; }
    public required List<TextBlockSpanDto> Spans { get; init; }
}

internal sealed record TextBlockSpanDto(string Id, string? Text, string? FieldId, LyricStyleOverrideDto? StyleOverride);

internal static partial class ProjectDtoMapper
{
    private static StackLayoutDto? ToDto(StackLayoutSpec? layout) => layout is null ? null : new()
    {
        Direction = layout.Direction.ToString(), MainAlign = layout.MainAlign.ToString(),
        CrossAlign = layout.CrossAlign.ToString(), GapPx = layout.GapPx, PaddingPx = layout.PaddingPx,
    };

    // Enum.TryParse 也接受数字和以逗号连接的名称。工程只保存单个枚举名。
    private static T ParseTextEnum<T>(string? text) where T : struct, Enum =>
        text is not null && Enum.IsDefined(typeof(T), text) ? Enum.Parse<T>(text) : (T)Enum.ToObject(typeof(T), -1);

    private static StackLayoutSpec? MapStack(StackLayoutDto? dto) => dto is null ? null : new()
    {
        Direction = ParseTextEnum<StackDirection>(dto.Direction), MainAlign = ParseTextEnum<StackAlignment>(dto.MainAlign),
        CrossAlign = ParseTextEnum<StackAlignment>(dto.CrossAlign), GapPx = dto.GapPx, PaddingPx = dto.PaddingPx,
    };

    private static SceneTextBlockDto? ToDto(SceneTextBlock? block) => block is null ? null : new()
    {
        Enabled = block.Enabled, StyleOverride = ToDto(block.StyleOverride), Layout = ToDto(block.Layout)!,
        Timing = new()
        {
            Mode = block.Timing.Mode.ToString(), StartUs = block.Timing.StartUs, EndUs = block.Timing.EndUs,
            StartOffsetUs = block.Timing.StartOffsetUs, EndOffsetUs = block.Timing.EndOffsetUs,
        },
        Rows = [.. block.Rows.Select(row => new TextBlockRowDto
        {
            Id = row.Id, HideWhenEmpty = row.HideWhenEmpty, SpaceAfterPx = row.SpaceAfterPx,
            StyleOverride = ToDto(row.StyleOverride),
            Spans = [.. row.Spans.Select(span => new TextBlockSpanDto(span.Id, span.Text, span.FieldId, ToDto(span.StyleOverride)))],
        })],
    };

    private static SceneTextBlock? MapTextBlock(SceneTextBlockDto? block, string path, List<ProjectIssue> issues)
    {
        if (block is null) return null;
        if (block.Timing is not { } timing || MapStack(block.Layout) is not { } layout || block.Rows is null
            || block.Rows.Any(row => row?.Spans is null || row.Spans.Any(span => span is null)))
        {
            DiagnosticList.Add(issues, DiagnosticCode.InvalidDisplayProgram, IssueSeverity.Error, "文本块的时段、布局、行和片段不能为空。", path);
            return null;
        }
        return new SceneTextBlock
        {
            Enabled = block.Enabled, Layout = layout, StyleOverride = MapStyleOverride(block.StyleOverride, path + ".styleOverride", issues),
            Timing = new()
            {
                Mode = ParseTextEnum<TextBlockTimeMode>(timing.Mode), StartUs = timing.StartUs, EndUs = timing.EndUs,
                StartOffsetUs = timing.StartOffsetUs, EndOffsetUs = timing.EndOffsetUs,
            },
            Rows = [.. block.Rows.Select((row, index) => new TextBlockRow
            {
                Id = row.Id, HideWhenEmpty = row.HideWhenEmpty, SpaceAfterPx = row.SpaceAfterPx,
                StyleOverride = MapStyleOverride(row.StyleOverride, $"{path}.rows[{index}].styleOverride", issues),
                Spans = [.. row.Spans.Select((span, i) => new TextBlockSpan
                {
                    Id = span.Id, Text = span.Text, FieldId = span.FieldId,
                    StyleOverride = MapStyleOverride(span.StyleOverride, $"{path}.rows[{index}].spans[{i}].styleOverride", issues),
                })],
            })],
        };
    }
}
