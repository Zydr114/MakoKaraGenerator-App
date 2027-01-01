using System.Globalization;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    private sealed record PreparedEdits(ProjectSession.EditCandidateCapture Capture, ProjectChangeSetDto Changes,
        ProjectEditResultDto[] Results);

    private async Task<ProjectCommandExecutionResult> ExecuteApplyEditsAsync(string clientId, ProjectSession session,
        ProjectCommandRequest request, Func<bool>? canCommit)
    {
        if (request.Command is not ApplyProjectEditsCommandDto command)
            return ProjectCommandExecutionResult.Rejected(new(BackendErrorCode.InvalidRequest, "批量编辑命令类型无效。", "command"));
        var work = await PrepareEditsAsync(clientId, session, request.ExpectedRevision, command.Edits, CancellationToken.None).ConfigureAwait(false);
        if (work.Error is { } error) return ProjectCommandExecutionResult.Rejected(error);
        if (!TryGet(clientId, session.ProjectSessionId, out var registered) || !ReferenceEquals(session, registered))
            return ProjectCommandExecutionResult.Rejected(new(BackendErrorCode.SessionNotFound, "工程会话已经关闭。"));
        return await session.CommitEditCandidateAsync(work.Prepared!.Capture, work.Prepared.Changes, work.Prepared.Results,
            canCommit, CancellationToken.None).ConfigureAwait(false);
    }

    private async Task<(PreparedEdits? Prepared, BackendErrorResponse? Error)> PrepareEditsAsync(string clientId,
        ProjectSession session, string expectedRevision, ProjectCommandDto[]? edits, CancellationToken cancellationToken)
    {
        if (edits is null || edits.Any(edit => edit is null)) return (null, new(BackendErrorCode.InvalidRequest, "edits 必须是具名编辑对象数组。", "edits"));
        foreach (var edit in edits)
            if (edit.Type is "project.applyEdits" or "history.undo" or "history.redo" or "audio.replaceAsset" or "audio.clear"
                or "audio.analysis.apply" or "lyrics.importAsset" or "composition.setBackgroundAsset")
                return (null, new(BackendErrorCode.CommandNotSupported, "编辑草稿不接受资源导入、外部任务、历史或嵌套批处理。", "edits"));
        if (ValidateLeadInEditIntents(edits) is { } leadInError) return (null, leadInError);
        edits = edits.Select(edit => ProjectSession.CanonicalCommand(new("0", edit)).Command).ToArray();
        var captured = await session.CaptureEditCandidateAsync(clientId, expectedRevision, cancellationToken).ConfigureAwait(false);
        if (captured.Error is { } captureError) return (null, captureError);
        var capture = captured.Capture!;
        if (EditPreparationCheckpoint is { } checkpoint) await checkpoint().ConfigureAwait(false);
        List<ProjectChangeSetDto> changes = [];
        List<ProjectEditResultDto> results = [];
        for (int index = 0; index < edits.Length; index++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            ProjectCommandDto edit = edits[index];
            if (ValidateCommandIntent(edit) is { } intentError) return (null, intentError with { Field = "edits[" + index + "]." + intentError.Field });
            ProjectCommandRequest input = new(capture.Candidate.ProjectRevision.ToString(CultureInfo.InvariantCulture), edit);
            var result = await ExecuteDetachedEditAsync(clientId, capture.Candidate, input, session).ConfigureAwait(false);
            if (!result.Accepted) return (null, result.Error! with { Field = "edits[" + index + "]." + result.Error!.Field });
            var response = result.Response!;
            changes.Add(response.ChangeSet);
            results.Add(ProjectCommandResultMapper.ToEditResult(index, edit.Type, response));
        }
        if (JsonSerializer.SerializeToUtf8Bytes(results).Length > Receipts.MaxReceiptBytes)
            return (null, new(BackendErrorCode.ResourceTooLarge, "完整编辑反馈超过命令回执预算。", "edits"));
        var merged = MergeEditChanges(changes);
        return (new(capture, merged, [.. results]), null);
    }

    private static BackendErrorResponse? ValidateLeadInEditIntents(ProjectCommandDto[] edits)
    {
        // Lead-in canonicalization reparses the strict DTO before hashing a batch or preparing a candidate.
        for (int index = 0; index < edits.Length; index++)
        {
            if (edits[index] is { } edit
                && (ProjectSession.CheckLeadInIntent(edit) ?? ProjectSession.CheckLeadInEditingIntent(edit)) is { } error)
                return error with { Field = "edits[" + index + "]." + error.Field };
        }
        return null;
    }

    private async Task<ProjectCommandExecutionResult> ExecuteDetachedEditAsync(string clientId, ProjectSession candidate, ProjectCommandRequest input,
        ProjectSession sourceSession)
    {
        if (input.Command is AppendTextCommandDto) return await ExecuteImportCommandAsync(clientId, candidate, input).ConfigureAwait(false);
        if (input.Command is ClearBackgroundCommandDto or SetBackgroundFitCommandDto or SetBackgroundPlaybackCommandDto)
        {
            var captured = await candidate.CaptureBackgroundCommandAsync(input).ConfigureAwait(false);
            if (captured.Error is { } error) return ProjectCommandExecutionResult.Rejected(error);
            // Pure background edits share the original interpreter. Media ownership stays with
            // the source session; a detached candidate must never acquire or release its resources.
            return await candidate.CommitBackgroundCommandAsync(input, captured.Capture!,
                () => sourceSession.OwnerClientId == clientId && TryGet(clientId, sourceSession.ProjectSessionId, out var current)
                    && ReferenceEquals(current, sourceSession),
                _ => throw new InvalidOperationException("候选背景编辑不能解析外部资源。"),
                _ => throw new InvalidOperationException("候选背景编辑不能取得外部资源租约。")).ConfigureAwait(false);
        }
        StyleTemplate? template = null;
        if (input.Command is ApplyPresetApplicationCommandDto or UpdatePresetApplicationCommandDto)
        {
            var captured = await TemplateLibrary.CaptureAssignmentTemplateAsync(input.Command).ConfigureAwait(false);
            if (!captured.Accepted) return ProjectCommandExecutionResult.Rejected(new(BackendErrorCode.SessionClosing, "模板库正在关闭。"));
            template = captured.Template;
        }
        return await candidate.ExecuteCommandAsync(input, CancellationToken.None, resolveTemplate: _ => template,
            measureWidths: SlotWidthMeasurement(clientId, input.Command)).ConfigureAwait(false);
    }

    private static ProjectChangeSetDto MergeEditChanges(List<ProjectChangeSetDto> edits)
    {
        static string[] Merge(IEnumerable<string[]> values) => [.. values.SelectMany(value => value).Distinct(StringComparer.Ordinal)];
        var merged = new ProjectChangeSetDto(Merge(edits.Select(edit => edit.Areas)), Merge(edits.Select(edit => edit.BranchIds)),
            Merge(edits.Select(edit => edit.LineIds)), Merge(edits.Select(edit => edit.TokenIds)), edits.Any(edit => edit.RequiresFullRefresh));
        if (JsonSerializer.SerializeToUtf8Bytes(merged).Length > ProjectCommandLimits.MaxChangeSetBytes)
            merged = merged with { BranchIds = [], LineIds = [], TokenIds = [], RequiresFullRefresh = true };
        return merged;
    }
}
