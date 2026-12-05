using System.Globalization;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSession
{
    private static bool IsLeadInEditing(ProjectCommandDto command) => command is SetLeadInGenerationCommandDto
        or PreviewLeadInGenerationCommandDto or ApplyLeadInGenerationCommandDto or DeleteLeadInAndExcludeCommandDto;

    internal static BackendErrorResponse? CheckLeadInEditingIntent(ProjectCommandDto command)
    {
        if (!IsLeadInEditing(command)) return null;
        try
        {
            if (!EditingCommandTypeMatches(command) || command.Target is not null || command.StartUs is not null
                || command.EndUs is not null || command.AnalysisJobId is not null) return LeadInInvalid("命令type、DTO或继承字段不匹配。");
            // The strict JSON reader applies to in-process callers as well.
            if (command is ApplyLeadInGenerationCommandDto { SelectedLineIds.Length: > 1000 })
                throw new ReadModelBudgetExceededException();
            var settings = command switch { SetLeadInGenerationCommandDto v => v.Settings, PreviewLeadInGenerationCommandDto v => v.Settings,
                ApplyLeadInGenerationCommandDto v => v.Settings, _ => null };
            if (settings?.ExcludedLineIds?.Length > 1000 || settings?.DurationUs?.Length > 64 * 1024
                || settings?.GapThresholdUs?.Length > 64 * 1024) throw new ReadModelBudgetExceededException();
            string? identity = command switch { SetLeadInGenerationCommandDto v => v.BranchId, PreviewLeadInGenerationCommandDto v => v.BranchId,
                ApplyLeadInGenerationCommandDto v => v.BranchId, DeleteLeadInAndExcludeCommandDto v => v.BranchId,
                _ => null };
            if (!IsStableId(identity)
                || settings?.ExcludedLineIds?.Any(id => !IsStableId(id)) == true
                || command is ApplyLeadInGenerationCommandDto apply && apply.SelectedLineIds?.Any(id => !IsStableId(id)) == true
                || command is DeleteLeadInAndExcludeCommandDto delete && !LeadInCueIdentity(delete.LeadInId))
                return LeadInInvalid("前奏身份或生成字段超出合法范围。");
            using (StyleIntentStream counter = new()) JsonSerializer.Serialize(counter, command, ReadModelJson);
            byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(command, ReadModelJson);
            _ = JsonSerializer.Deserialize<ProjectCommandDto>(bytes, ReadModelJson);
            return null;
        }
        catch (Exception exception) when (exception is ReadModelBudgetExceededException or StyleCommandBudgetExceededException) { return LeadInEditingBudget(); }
        catch (Exception exception) when (exception is JsonException or ArgumentException or InvalidOperationException)
        { return LeadInInvalid("前奏制作命令必须符合严格完整字段格式。"); }
    }

    private static ProjectCommandDto CanonicalLeadInEditingCommand(ProjectCommandDto command)
    {
        ProjectCommandDto detached = JsonSerializer.Deserialize<ProjectCommandDto>(JsonSerializer.SerializeToUtf8Bytes(command, ReadModelJson), ReadModelJson)!;
        LeadInGenerationSettingsDto? Settings(LeadInGenerationSettingsDto? s) => s is null ? null : s with
        { GapThresholdUs = Canonical(s.GapThresholdUs), DurationUs = Canonical(s.DurationUs) };
        static string Canonical(string value) => TryParseMicroseconds(value, out long parsed) ? Us(parsed) : value;
        return detached switch
        {
            SetLeadInGenerationCommandDto v => v with { Settings = Settings(v.Settings) },
            PreviewLeadInGenerationCommandDto v => v with { Settings = Settings(v.Settings) },
            ApplyLeadInGenerationCommandDto v => v with { Settings = Settings(v.Settings) },
            _ => detached,
        };
    }

    private void TryPrepareLeadInEditing(Project before, ProjectCommandDto command, out Project after,
        out OrchestrationLeadInCommandResultDto? result, out LeadInGenerationCommandResultDto? generationResult,
        out BackendErrorResponse? error)
    {
        after = before; result = null; generationResult = null; error = CheckLeadInEditingIntent(command);
        if (error is not null) return;
        try
        {
            GuardNodeCreationTree(before);
            if (PresentationValidator.Validate(before).HasErrors) throw new InvalidNodeCreationTreeException();
            var tree = before.LyricPresentation.WithDefaultPrograms(before.Lyrics);
            Project input = ReferenceEquals(tree, before.LyricPresentation) ? before : before with { LyricPresentation = tree };
            GuardNodeCreationTree(input);
            ValidationReport report = ValidationReport.Empty;
            string operation = command.Type["orchestration.".Length..];
            (string? branchId, LeadInGenerationSettingsDto? dto) = command switch
            {
                SetLeadInGenerationCommandDto c => (c.BranchId, c.Settings),
                PreviewLeadInGenerationCommandDto c => (c.BranchId, c.Settings),
                ApplyLeadInGenerationCommandDto c => (c.BranchId, c.Settings),
                DeleteLeadInAndExcludeCommandDto c => (c.BranchId, null),
                _ => (null, null),
            };
            if (!IsStableId(branchId)) { error = LeadInInvalid("需要有效branchId。"); return; }
            var program = tree.FindProgram(branchId!);
            var branch = input.Lyrics.Branches.FirstOrDefault(b => b.Id == branchId);
            if (program is null || branch is null) { error = LeadInRejected("来源不存在。", "command.branchId", "SourceMissing"); return; }
            if (command is DeleteLeadInAndExcludeCommandDto delete)
            {
                if (!LeadInCueIdentity(delete.LeadInId)) { error = LeadInInvalid("前奏身份无效。"); return; }
                var existing = program.LeadIns.FirstOrDefault(c => c.Id == delete.LeadInId);
                if (existing is null) { error = LeadInRejected("前奏不存在。", "command.leadInId", "TargetStale"); return; }
                if (!LeadInEditor.TryDeleteLeadIn(input, program.Id, existing.Id, true, out after, out report))
                { error = LeadInValidation(report); return; }
                result = new(operation, branchId, existing.Id, !ReferenceEquals(input, after));
            }
            else
            {
                LeadInGenerationSettings? settings = null;
                if (dto is not null)
                {
                    if (!TryParseMicroseconds(dto.DurationUs, out long duration) || duration <= 0
                        || !TryParseMicroseconds(dto.GapThresholdUs, out long gap) || gap < 0
                        || dto.ExcludedLineIds is null || dto.ExcludedLineIds.Length > 1000
                        || dto.ExcludedLineIds.Any(id => !IsStableId(id))
                        || dto.ExcludedLineIds.Distinct(StringComparer.Ordinal).Count() != dto.ExcludedLineIds.Length)
                    { error = LeadInInvalid("生成时长、阈值或排除列表无效。"); return; }
                    if (dto.ExcludedLineIds.Any(id => !branch.Lines.Any(line => line.Id == id)))
                    { error = LeadInRejected("排除目标不存在。", "command.settings.excludedLineIds", "TargetStale"); return; }
                    settings = new() { IncludeOpening = dto.IncludeOpening, IncludeLongGaps = dto.IncludeLongGaps,
                        DurationUs = duration, GapThresholdUs = gap,
                        ExcludedLineIds = [.. dto.ExcludedLineIds] };
                }
                LeadInAnalysis? analysis = null;
                string[] selected = [];
                if (command is SetLeadInGenerationCommandDto)
                {
                    if (!PresentationEditor.TrySetTree(input, tree with { Programs = tree.Programs.Replace(program,
                        program with { LeadInGeneration = settings }) }, out after, out report))
                    { error = LeadInValidation(report); return; }
                }
                else
                {
                    if (settings is null) { error = LeadInInvalid("分析和应用需要完整settings。"); return; }
                    if (branch.Lines.Length > 1000) throw new ReadModelBudgetExceededException();
                    analysis = LeadInGeneration.Analyze(input, program.Id, settings);
                    if (command is ApplyLeadInGenerationCommandDto apply)
                    {
                        selected = apply.SelectedLineIds ?? [];
                        if (apply.SelectedLineIds is null || selected.Length > 1000 || selected.Any(id => !IsStableId(id))
                            || selected.Distinct(StringComparer.Ordinal).Count() != selected.Length)
                        { error = LeadInInvalid("selectedLineIds必须是唯一完整来源行身份列表。"); return; }
                        if (selected.Any(id => !branch.Lines.Any(line => line.Id == id)))
                        { error = LeadInRejected("应用目标不存在。", "command.selectedLineIds", "TargetStale"); return; }
                        if (!LeadInGeneration.TryApply(input, program.Id, settings, selected, out after, out report))
                        { error = LeadInValidation(report); return; }
                    }
                    // A preview always preserves the exact source reference, dirty state and redo.
                    else after = before;
                }
                ReadModelBudget budget = new();
                generationResult = new(operation, branchId!, ProjectGenerationSettings(settings, budget),
                    analysis is null ? [] : [.. analysis.Candidates.Select(c => ProjectGenerationCandidate(input, program, c, budget))],
                    analysis is null ? [] : [.. analysis.Report.Issues.Select(issue =>
                    { budget.Item(); budget.Text(issue.Code.ToString(), issue.Severity.ToString(), issue.Message, issue.Location);
                        return new LeadInGenerationDiagnosticDto(issue.Code.ToString(), issue.Severity.ToString(), issue.Message, issue.Location); })], selected.ToArray(), false);
            }
            if (ReferenceEquals(input, after)) after = before;
            bool changed = !ReferenceEquals(before, after);
            if (result is not null) result = result with { Changed = changed };
            if (generationResult is not null) generationResult = generationResult with { Changed = changed };
            GuardNodeCreationTree(after);
            string revision = changed ? Us(checked(ProjectRevision + 1)) : RevisionText;
            _ = BuildOrchestration(after, revision);
            ProjectChangeSetDto changes = changed ? new(["orchestration", "renderInputs"], [], [], [], true) : new([], [], [], [], false);
            ProjectCommandResponse upper = new(ProjectSessionId, RevisionText, revision, changed, false, false, false,
                changed ? command.Type : Workspace.UndoName, changed ? null : Workspace.RedoName, changes,
                EventCursor: HostInstanceId + ":" + OwnerClientId + ":" + long.MaxValue.ToString(CultureInfo.InvariantCulture),
                LeadInResult: result, LeadInGenerationResult: generationResult);
            if (JsonSerializer.SerializeToUtf8Bytes(BackendOperationResult<ProjectCommandResponse>.Success(upper), ReadModelJson).Length > _branchReceiptMaxBytes)
                throw new ReadModelBudgetExceededException();
        }
        catch (ReadModelBudgetExceededException) { after = before; error = LeadInEditingBudget(); }
        catch (InvalidNodeCreationTreeException) { after = before; error = LeadInRejected("源展示树无效。", "command", "PresentationInvalid"); }
        catch (Exception exception) when (exception is JsonException or ArgumentException or InvalidOperationException)
        { after = before; error = LeadInInvalid("前奏制作字段或外观值无效。"); }
    }

    private static bool LeadInCueIdentity(string? id) => !string.IsNullOrWhiteSpace(id) && id.Length <= 4096;
    private static string Us(long value) => value.ToString(CultureInfo.InvariantCulture);

    private static BackendErrorResponse LeadInEditingBudget() => new(BackendErrorCode.ResourceTooLarge,
        "前奏意图、最多1000分析行、源或候选树、完整读模型、分析报告或回执超过预算；工程未改变。", "command");

    private static LeadInGenerationSettingsDto? ProjectGenerationSettings(LeadInGenerationSettings? value, ReadModelBudget budget)
    {
        if (value is null) return null;
        budget.Item(value.ExcludedLineIds.Length + 1);
        foreach (string id in value.ExcludedLineIds) budget.Text(id);
        return new(value.IncludeOpening, value.IncludeLongGaps, Us(value.GapThresholdUs), Us(value.DurationUs), value.ExcludedLineIds.ToArray());
    }
    private static LeadInGenerationCandidateDto ProjectGenerationCandidate(Project project, LyricDisplayProgram program, LeadInCandidate candidate, ReadModelBudget budget)
    {
        budget.Item(); budget.Text(candidate.TargetLineId);
        return new(candidate.TargetLineId, candidate.Status.ToString(), candidate.Reason.ToString(),
            candidate.Existing is null ? null : ProjectLeadIn(project, program, candidate.Existing, budget),
            candidate.Proposed is null ? null : ProjectLeadIn(project, program, candidate.Proposed, budget),
            candidate.Range is { } range ? Us(range.StartUs) : null, candidate.Range is { } end ? Us(end.EndUs) : null,
            candidate.Anchor is { } anchor ? new(Us(anchor.TimeUs), anchor.TimingStatus.ToString(), anchor.UsesLineTime, anchor.HasMissingPrefix) : null);
    }
}
