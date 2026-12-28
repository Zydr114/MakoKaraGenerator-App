using System.Globalization;
using System.Text.Json;
using MakoKaraGenerator.Application.Editing;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSession
{
    private static bool CanContainNodes(SceneContainerDefinition node) =>
        node.TextBlock is null && node.Layout is null or { Kind: LyricContainerLayoutKind.Stack };

    // In-process callers get the same closed shape, decimal normalization and private
    // immutable input snapshot as HTTP callers, including arrays nested in style values.
    private static ProjectCommandDto CloneTextBlockCommand(ProjectCommandDto command)
    {
        _ = MeasureReadModel(command);
        return JsonSerializer.Deserialize<ProjectCommandDto>(JsonSerializer.SerializeToUtf8Bytes(command, ReadModelJson), ReadModelJson)!;
    }

    private static StackLayoutSpec ReadStack(StackLayoutSpecDto value) => new()
    {
        Direction = Enum.Parse<StackDirection>(value.Direction), MainAlign = Enum.Parse<StackAlignment>(value.MainAlign),
        CrossAlign = Enum.Parse<StackAlignment>(value.CrossAlign), GapPx = value.GapPx, PaddingPx = value.PaddingPx,
    };

    private static StackLayoutSpecDto ProjectStack(StackLayoutSpec value) => new(value.Direction.ToString(),
        value.MainAlign.ToString(), value.CrossAlign.ToString(), value.GapPx, value.PaddingPx);

    private static BackendErrorResponse? PrepareTextBlocks(Project before, LyricPresentationDefinition tree,
        SetTextBlocksCommandDto command, out Project after)
    {
        after = before;
        try
        {
            var nodes = tree.Nodes.ToBuilder();
            var edited = new HashSet<string>(StringComparer.Ordinal);
            foreach (var edit in command.Blocks)
            {
                if (!IsStableId(edit.Id) || !edited.Add(edit.Id) || !IsStableId(edit.Name)
                    || !TryReadPlacement(edit.Placement, out var placement))
                    return PropertiesInvalid("需要唯一的文本块标识、名称与有效位置。");
                var node = tree.FindNode(edit.Id);
                if (node is null)
                {
                    if (!edit.Id.StartsWith("node/", StringComparison.Ordinal) || edit.Id.Length == 5
                        || edit.Id[5..].Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('-' or '_'))
                        || before.Lyrics.AllLines.Any(line => line.Id == edit.Id))
                        return PropertiesInvalid("新建文本块需要不重复的 node/ 标识。");
                }
                else if (node.TextBlock is null)
                    return StructureRejected("目标标识已用于其他节点。", "command.blocks", "IdentityConflict");
                if (edit.ParentId is { } parentId && (tree.FindNode(parentId) is not { } parent || !CanContainNodes(parent)))
                    return StructureRejected("文本块的父节点必须是普通组或堆叠组。", "command.blocks", "ContainerInvalid");
                var updated = (node ?? new SceneContainerDefinition { Id = edit.Id }) with
                {
                    ParentId = edit.ParentId, Name = edit.Name, Placement = placement!,
                    ReferenceRect = new(edit.ReferenceRect.WidthRatio, edit.ReferenceRect.HeightRatio),
                    TextBlock = ReadTextBlock(edit.TextBlock),
                };
                if (node is null) nodes.Add(updated);
                else nodes[tree.Nodes.IndexOf(node)] = updated;
            }
            var candidate = tree with
            {
                SongFields = [.. command.SongFields.Select(field => new SongField(field.Id, field.Name, field.Value))],
                Nodes = nodes.ToImmutable(),
            };
            if (tree == candidate) return null;
            GuardNodeCreationTree(before with { LyricPresentation = candidate });
            if (!PresentationEditor.TrySetTree(before, candidate, out after, out var report))
                return StructureRejected(report.Issues.First().Message, "command", "PresentationInvalid");
            return null;
        }
        catch (ReadModelBudgetExceededException) { return NodeCreationBudget(); }
        catch (Exception exception) when (exception is ArgumentException or JsonException or EffectPackageException
            or InvalidNodeCreationTreeException or InvalidOperationException or OverflowException)
        { return PropertiesRejected(); }
    }

    private static SceneTextBlock ReadTextBlock(SceneTextBlockDto value)
    {
        var timing = value.Timing;
        return new()
        {
            Enabled = value.Enabled, Layout = ReadStack(value.Layout), StyleOverride = Style(value.Style),
            Timing = new()
            {
                Mode = Enum.Parse<TextBlockTimeMode>(timing.Mode),
                StartUs = Parse(timing.StartUs), EndUs = Parse(timing.EndUs),
                StartOffsetUs = Parse(timing.StartOffsetUs), EndOffsetUs = Parse(timing.EndOffsetUs),
            },
            Rows = [.. value.Rows.Select(row => new TextBlockRow
            {
                Id = row.Id, HideWhenEmpty = row.HideWhenEmpty, SpaceAfterPx = row.SpaceAfterPx, StyleOverride = Style(row.Style),
                Spans = [.. row.Spans.Select(span => new TextBlockSpan
                    { Id = span.Id, Text = span.Text, FieldId = span.FieldId, StyleOverride = Style(span.Style) })],
            })],
        };

        static long Parse(string us) => long.Parse(us, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
        static LyricStyleOverride? Style(StyleChangeDto[] changes) => changes.Length == 0 ? null
            : ProjectStyleEditUseCase.ApplyChanges(LyricStyleOverride.Empty, changes.Select(CoreStyleChange));
    }

    private TextBlockRangeDto BlockRange(TextBlockTiming timing, Project project, LyricPresentationDefinition tree)
    {
        var range = TextBlockResolver.ResolveTime(timing, project.Lyrics, tree, project.Composition, AudioDurationUs);
        return new(Us(range.StartUs), Us(range.EndUs), range.Warning);
    }

    private static SceneTextBlockDto ProjectTextBlock(SceneTextBlock value, ReadModelBudget budget)
    {
        StyleChangeDto[] Style(LyricStyleOverride? style) => ProjectLocalStyle(style, budget, wholeEffects: true);
        budget.Item(value.Rows.Length + 1);
        var timing = value.Timing;
        return new(value.Enabled, new(timing.Mode.ToString(), Us(timing.StartUs), Us(timing.EndUs), Us(timing.StartOffsetUs),
            Us(timing.EndOffsetUs)), ProjectStack(value.Layout), [.. value.Rows.Select(row =>
        {
            budget.Text(row.Id); budget.Item(row.Spans.Length);
            return new TextBlockRowDto(row.Id, row.HideWhenEmpty, row.SpaceAfterPx, [.. row.Spans.Select(span =>
            {
                budget.Text(span.Id, span.FieldId, span.Text);
                return new TextBlockSpanDto(span.Id, span.FieldId, span.Text, Style(span.StyleOverride));
            })], Style(row.StyleOverride));
        })], Style(value.StyleOverride));
    }
}
