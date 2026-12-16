using System.Collections.Immutable;
using MakoKaraGenerator.Application.Editing;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSession
{
    private static PerformerDto ProjectPerformer(PerformerDefinition performer, ReadModelBudget budget)
    {
        budget.Text(performer.Id, performer.Name);
        return new(performer.Id, performer.Name, StyleColor(performer.Color));
    }

    private static string[]? ProjectPerformerIds(ImmutableArray<string>? ids, ReadModelBudget? budget)
    {
        if (ids is not { } values) return null;
        budget?.Item(values.Length);
        foreach (var id in values) budget?.Text(id);
        return values.ToArray();
    }

    private static PerformersReadModelDto PerformersModel(Project project, long revision)
    {
        ReadModelBudget budget = new();
        budget.Item(project.Performers.Length);
        return new(revision, [.. project.Performers.Select(p => ProjectPerformer(p, budget))]);
    }

    internal Task<BackendOperationResult<PerformersReadModelDto>> ReadPerformersAsync(string? expectedRevision,
        CancellationToken token) => ReadModelAsync(expectedRevision, () =>
            BoundedReadModel(PerformersModel(Workspace.Project, ProjectRevision)), token, "performers");

    internal static BackendErrorResponse? CheckPerformerIntent(ProjectCommandDto command)
    {
        if (command is not (AddPerformerCommandDto or UpdatePerformerCommandDto or ReorderPerformersCommandDto
            or RemovePerformerCommandDto or SetLyricPerformersCommandDto)) return null;
        try
        {
            if (command is SetLyricPerformersCommandDto { Targets.Length: > PerformerEditUseCase.MaxTargets }
                or SetLyricPerformersCommandDto { PerformerIds.Length: > PerformerEditUseCase.MaxPerformers }
                or ReorderPerformersCommandDto { PerformerIds.Length: > PerformerEditUseCase.MaxPerformers })
                throw new ReadModelBudgetExceededException();
            ValidateIntentBytes(command, 256 * 1024);
            return null;
        }
        catch (ReadModelBudgetExceededException)
        {
            return new(BackendErrorCode.ResourceTooLarge, "演唱者命令超过目标数量或 256 KiB 意图预算。", "command");
        }
    }

    private static ProjectChangeSetDto PerformerChangeSet(bool lyrics) =>
        new([lyrics ? "lyrics" : "performers", "renderInputs"], [], [], [], true);

    private bool TryPreparePerformerCommand(Project before, ProjectCommandDto command, out Project after,
        out ProjectChangeSetDto? changeSet, out BackendErrorResponse? error)
    {
        after = before;
        changeSet = null;
        error = null;
        if (command is not (AddPerformerCommandDto or UpdatePerformerCommandDto or ReorderPerformersCommandDto
            or RemovePerformerCommandDto or SetLyricPerformersCommandDto)) return false;
        try
        {
            if (HasTimingFields(command) || command.AnalysisJobId is not null) throw new ArgumentException("命令包含无关字段。");
            after = command switch
            {
                AddPerformerCommandDto { Color: { } color } add => PerformerEditUseCase.Add(before, add.Name, CoreColor(color), add.Id),
                UpdatePerformerCommandDto update => PerformerEditUseCase.Update(before, update.PerformerId, update.Name,
                    update.Color is null ? null : CoreColor(update.Color)),
                ReorderPerformersCommandDto reorder => PerformerEditUseCase.Reorder(before, reorder.PerformerIds),
                RemovePerformerCommandDto remove => PerformerEditUseCase.Remove(before, remove.PerformerId),
                SetLyricPerformersCommandDto { Targets.Length: >= 1 and <= PerformerEditUseCase.MaxTargets } set =>
                    PerformerEditUseCase.SetPerformers(before, [.. set.Targets.Select(t => t is null
                        ? throw new ArgumentException("缺少歌词目标。") : new PerformerTarget(t.Kind, t.BranchId, t.LineId, t.TokenId))],
                        set.Mode, set.PerformerIds),
                _ => throw new ArgumentException("缺少颜色或歌词目标超出预算。"),
            };
            bool changed = !ReferenceEquals(before, after);
            changeSet = changed ? PerformerChangeSet(command is SetLyricPerformersCommandDto) : new([], [], [], [], false);
            if (changed && command is SetLyricPerformersCommandDto annotations)
            {
                long bytes = 0;
                foreach (var target in annotations.Targets.DistinctBy(t => (t.BranchId, t.LineId)))
                {
                    bytes += target.LineId is null ? ValidateBranchMetadataBudget(after, target.BranchId)
                        : ValidateContentLineBudget(after, target.BranchId, target.LineId);
                    if (bytes > StyleEditingLimits.MaxPreparedBytes) throw new ReadModelBudgetExceededException();
                }
            }
            else if (changed) _ = MeasureReadModel(PerformersModel(after, checked(ProjectRevision + 1)));
            ValidateEditReceipt(changed, command.Type, changeSet);
        }
        catch (ArgumentException ex) { error = new(BackendErrorCode.CommandRejected, ex.Message, "command"); }
        catch (ReadModelBudgetExceededException) { error = new(BackendErrorCode.ResourceTooLarge, "演唱者编辑超过读模型预算。", "command"); }
        return true;
    }
}
