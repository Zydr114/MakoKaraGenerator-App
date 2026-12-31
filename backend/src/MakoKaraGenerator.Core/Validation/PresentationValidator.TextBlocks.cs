using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Core.Validation;

public static partial class PresentationValidator
{
    // 引用展开后也要限制文本量，避免重复的长字段绕过源大小限制。
    private static bool IsInline(string? text, int max) =>
        text is not null && text.Length <= max && text.AsSpan().IndexOfAny('\r', '\n', '\0') < 0;

    private static bool ValidKey(string? id) => !string.IsNullOrWhiteSpace(id) && IsInline(id, 128);

    internal static ValidationReport ValidateTextBlocks(LyricPresentationDefinition tree)
    {
        List<ProjectIssue> issues = [];
        void Error(string message, string path) => DiagnosticList.Add(issues, DiagnosticCode.InvalidDisplayProgram,
            IssueSeverity.Error, message, "project.lyricPresentation." + path);
        Dictionary<string, string> fields = new(StringComparer.Ordinal);
        if (tree.SongFields.IsDefault || tree.SongFields.Length > 256)
            Error("歌曲字段集合缺失或超过 256 项。", "songFields");
        else
            foreach (var field in tree.SongFields)
                if (field is null || !ValidKey(field.Id) || !ValidKey(field.Name) || !IsInline(field.Value, 4096)
                    || !fields.TryAdd(field.Id, field.Value))
                    Error("歌曲字段必须有唯一标识、名称和不超过 4096 个字符的单行值。", "songFields");

        // 与前端草稿相同，按每次引用代入后的 UTF-16 长度计数，避免实际拼接大字符串。
        long enabledLength = 0;
        var parents = tree.Nodes.Select(node => node.ParentId).ToHashSet(StringComparer.Ordinal);
        foreach (var node in tree.Nodes)
        {
            var path = $"nodes[{node.Id}]";
            if (node.Layout is { } layout)
            {
                if (layout.Kind == LyricContainerLayoutKind.Stack)
                {
                    if (layout.Stack is not { IsValid: true } || layout.DefaultPlacement is not null
                        || layout.SafeArea != NormalizedSafeArea.Full || layout.MaxWidthRatio != .9
                        || layout.SlotAnimation is not null || !layout.SlotIds.IsEmpty)
                        Error("堆叠组需要有效排列规则，不能携带歌词布局和槽位设置。", path + ".layout");
                }
                else if (layout.Stack is not null) Error("只有堆叠组可设置堆叠参数。", path + ".layout.stack");
            }
            if (node.TextBlock is not { } block) continue;
            path += ".textBlock";
            if (node.Layout is not null || parents.Contains(node.Id) || block.Layout is not { IsValid: true, Direction: StackDirection.Vertical })
                Error("文本块必须是独立叶节点，块内各行按纵向排列。", path);
            if (block.Timing is not { } timing || !Enum.IsDefined(timing.Mode)
                || timing.StartUs < 0 || timing.EndUs < 0 || timing.Mode == TextBlockTimeMode.Custom && timing.EndUs <= timing.StartUs)
                Error("文本块时段无效。自定义终点必须晚于起点。", path + ".timing");
            if (block.Rows.IsDefault || block.Rows.Length > 256)
            {
                Error("每个文本块最多允许 256 行。", path + ".rows");
                continue;
            }
            var blockStyle = ResolveStyle(LyricStyle.Default, node.StyleOverride, $"nodes[{node.Id}]");
            HashSet<string> rowIds = new(StringComparer.Ordinal);
            int characters = 0;
            foreach (var row in block.Rows)
            {
                if (row is null || !ValidKey(row.Id) || !rowIds.Add(row.Id) || row.SpaceAfterPx is not (>= 0 and <= 65536)
                    || row.Spans.IsDefault || row.Spans.Length > 128)
                {
                    Error("文本行需要唯一标识、非负段后间距和不超过 128 个片段。", path + ".rows");
                    continue;
                }
                var rowPath = $"{path}.rows[{row.Id}]";
                var rowStyle = ResolveStyle(blockStyle, row.StyleOverride, rowPath);
                HashSet<string> spanIds = new(StringComparer.Ordinal);
                foreach (var span in row.Spans)
                {
                    if (span is null || !ValidKey(span.Id) || !spanIds.Add(span.Id)
                        || (span.Text is null) == (span.FieldId is null)
                        || span.Text is not null && !IsInline(span.Text, 4096)
                        || span.FieldId is not null && !fields.ContainsKey(span.FieldId))
                    {
                        Error("片段必须有唯一标识，且只能指定单行文字或已有歌曲字段。", rowPath + ".spans");
                        continue;
                    }
                    characters += (span.Text ?? fields[span.FieldId!]).Length;
                    _ = ResolveStyle(rowStyle, span.StyleOverride, $"{rowPath}.spans[{span.Id}]");
                }
            }
            if (characters > 65536) Error("文本块代入字段后不能超过 65536 个字符。", path);
            if (block.Enabled) enabledLength += characters;
        }
        if (enabledLength > 200_000)
            DiagnosticList.Add(issues, DiagnosticCode.LargeTextBlockExpansion, IssueSeverity.Warning,
                "已启用的字幕代入歌曲字段后总长度超过 20 万，预览和导出可能占用较多内存。可减少重复引用或停用部分字幕。",
                "project.lyricPresentation.nodes");
        return ValidationReport.From(issues);

        LyricStyle ResolveStyle(LyricStyle parent, LyricStyleOverride? overlay, string location)
        {
            if (overlay is null) return parent;
            if (TextBlockStyleSupport.Project(overlay) == overlay)
            {
                try
                {
                    return LyricStyleResolver.Resolve(parent, lineOverride: overlay).Style;
                }
                catch (ArgumentException exception)
                {
                    Error(exception.Message, location + ".styleOverride");
                    return parent;
                }
            }
            Error("文本块仅支持字体、填充、描边、阴影、辉光与不透明度。", location + ".styleOverride");
            return parent;
        }
    }
}
