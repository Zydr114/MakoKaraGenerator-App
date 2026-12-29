using System.Globalization;
using System.Text.Json;
using MakoKaraGenerator.Application.Editing;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSession
{
    internal Task<BackendOperationResult<EffectPackageContents>> ReadRegisteredPackageAsync(
        EffectPackageReferenceDto reference, CancellationToken cancellationToken) =>
        ReadModelAsync(reference.ProjectRevision, () =>
        {
            var package = Workspace.Project.Effects.Packages.FirstOrDefault(item =>
                item.PackageId == reference.PackageId && item.Revision == reference.PackageRevision);
            return package is null
                ? BackendOperationResult<EffectPackageContents>.Rejected(new(BackendErrorCode.ResourceNotFound,
                    "工程未注册该效果包修订。", "reference.packageRevision"))
                : BackendOperationResult<EffectPackageContents>.Success(package);
        }, cancellationToken);

    internal Task<BackendOperationResult<ProjectPresetApplicationSnapshotResponse>> ReadPresetApplicationSnapshotAsync(
        string? expectedRevision, string applicationId, CancellationToken cancellationToken) =>
        ReadModelAsync(expectedRevision, () =>
        {
            var item = Workspace.Project.PresetApplications.Items.FirstOrDefault(app => app.Id == applicationId);
            if (item is null)
                return BackendOperationResult<ProjectPresetApplicationSnapshotResponse>.Rejected(
                    new(BackendErrorCode.ResourceNotFound, "模板分配不存在。", "applicationId"));
            var snapshot = item.Snapshot;
            ReadModelBudget budget = new();
            budget.Item(snapshot.Properties.Length + snapshot.EffectRecipes.Length + snapshot.Packages.Length);
            EffectPackageReferenceDto[] references = [.. snapshot.Packages.Select(package =>
                new EffectPackageReferenceDto("project", package.PackageId, package.Revision,
                    ProjectSessionId: ProjectSessionId, ProjectRevision: RevisionText))];
            var definition = TemplateLibraryCoordinator.ExportFullDefinition(snapshot, references);
            return BoundedReadModel(new ProjectPresetApplicationSnapshotResponse(ProjectSessionId, RevisionText, item.Id, definition));
        }, cancellationToken, "snapshot");

    internal Task<BackendOperationResult<ProjectPresetApplicationRecipesResponse>> ReadPresetApplicationRecipesAsync(
        string? expectedRevision, string applicationId, CancellationToken cancellationToken) =>
        ReadModelAsync(expectedRevision, () =>
        {
            var item = Workspace.Project.PresetApplications.Items.FirstOrDefault(app => app.Id == applicationId);
            if (item is null)
                return BackendOperationResult<ProjectPresetApplicationRecipesResponse>.Rejected(
                    new(BackendErrorCode.ResourceNotFound, "模板分配不存在。", "applicationId"));
            return ProjectRecipes(item, RevisionText, cancellationToken);
        }, cancellationToken, "recipes");

    private BackendOperationResult<ProjectPresetApplicationRecipesResponse> ProjectRecipes(PresetApplication item,
        string revision, CancellationToken cancellationToken)
    {
        ReadModelBudget budget = new();
        budget.Text(ProjectSessionId, revision, item.Id);
        budget.Item(item.Snapshot.EffectRecipes.Length);
        List<ProjectPresetRecipeDto> recipes = [];
        Dictionary<(string, string), EffectPackageSchemaDto> packages = [];
        var presentation = Workspace.Project.LyricPresentation;
        // 字幕允许只应用模板的一部分。读取保留的配方时以实际执行投影为准，快照和覆写原值不动。
        var running = item.Target.Kind == ProjectEffectBindingKind.Node && presentation.FindNode(item.Target.Id!)?.TextBlock is not null
            ? item.ProjectInstances(presentation).Where(instance => instance.Enabled).Select(instance => instance.Id).ToHashSet(StringComparer.Ordinal)
            : null;
        foreach (var recipe in item.Snapshot.EffectRecipes)
        {
            var overlay = item.RecipeOverrides.GetValueOrDefault(recipe.RecipeId);
            string parameters = overlay?.Parameters?.Json ?? "{}";
            budget.Text(recipe.RecipeId, recipe.Name, recipe.PackageId, recipe.Revision, recipe.ExportId, recipe.Parameters.Json, parameters);
            string effective = recipe.Parameters.Merge(overlay?.Parameters).Json;
            budget.Text(effective);
            bool enabled = running is null ? item.IsRecipeEnabled(recipe)
                : item.Identities.Any(identity => identity.RecipeId == recipe.RecipeId && running.Contains(identity.InstanceId));
            recipes.Add(new(recipe.RecipeId, recipe.Name, (TemplateEffectTargetDto)recipe.Target, recipe.PackageId,
                recipe.Revision, recipe.ExportId, recipe.Enabled, overlay?.Enabled, enabled,
                recipe.Parameters.Json, parameters, effective, overlay is not null));

            var key = (recipe.PackageId, recipe.Revision);
            if (packages.ContainsKey(key)) continue;
            var package = item.Snapshot.Packages.Single(p => p.PackageId == recipe.PackageId && p.Revision == recipe.Revision);
            budget.Item(1 + package.Files.Length);
            budget.Text(package.PackageId, package.Revision, package.Name, package.Version);
            var schema = EffectPackageProjection.ProjectEffectPackageDeclarations(package, cancellationToken);
            budget.Item(schema.Parameters.Length + schema.Exports.Length);
            foreach (var parameter in schema.Parameters)
            {
                budget.Item(parameter.Options.Length);
                budget.Text(parameter.Id, parameter.Type, parameter.Label, parameter.Unit, parameter.DefaultValueJson,
                    parameter.MinimumJson, parameter.MaximumJson);
                foreach (var option in parameter.Options) budget.Text(option.Label, option.Value);
            }
            foreach (var export in schema.Exports)
            {
                budget.Item(export.ParameterIds.Length + export.BindingKinds.Length);
                budget.Text(export.Id, export.Name, export.Kind, export.Declaration.GetRawText());
                budget.Text(export.ParameterIds);
                budget.Text(export.BindingKinds);
            }
            foreach (var file in schema.Files) budget.Text(file.Path, file.Role, file.Sha256);
            packages.Add(key, new(package.PackageId, package.Revision, package.Name, package.Version, schema.StructureValid,
                schema.Parameters, schema.Exports, schema.Files));
        }
        return BoundedReadModel(new ProjectPresetApplicationRecipesResponse(ProjectSessionId, revision, item.Id,
            [.. recipes], [.. packages.Values]));
    }

    internal static BackendErrorResponse? CheckPresetApplicationIntent(ProjectCommandDto command)
    {
        if (command is not (ApplyPresetApplicationCommandDto or UpdatePresetApplicationCommandDto
            or SetPresetApplicationEnabledCommandDto or RemovePresetApplicationCommandDto
            or PatchRecipeOverrideCommandDto or RestoreRecipeOverrideCommandDto or ForkPresetToTargetsCommandDto) && !IsPresetApplicationCommand(command)) return null;
        try
        {
            if (command.Target is not null || command.StartUs is not null || command.EndUs is not null || command.AnalysisJobId is not null)
                throw new JsonException("模板分配不接受时间或分析字段。");
            using (PresetIntentStream counter = new()) JsonSerializer.Serialize(counter, command, ReadModelJson);
            _ = JsonSerializer.Deserialize<ProjectCommandDto>(JsonSerializer.SerializeToUtf8Bytes(command, ReadModelJson), ReadModelJson);
            return null;
        }
        catch (PresetIntentBudgetExceededException)
        { return new(BackendErrorCode.ResourceTooLarge, "模板分配意图超过64KiB预算。", "command"); }
        catch (Exception ex) when (ex is JsonException or ArgumentException)
        { return new(BackendErrorCode.InvalidRequest, ex.Message, "command"); }
    }

    private static PresetApplicationTargetDto[] ClonePresetTargets(PresetApplicationTargetDto[] targets) =>
        [.. targets.Select(target => target is null ? null! : target with { ClipIds = target.ClipIds?.ToArray() })];

    private static ProjectCommandDto ClonePresetApplicationCommand(ProjectCommandDto command) => command switch
    {
        ApplyPresetApplicationCommandDto apply => apply with { Targets = apply.Targets is null ? null : ClonePresetTargets(apply.Targets),
            BranchInputs = apply.BranchInputs is null ? null : new(apply.BranchInputs, StringComparer.Ordinal) },
        UpdatePresetApplicationCommandDto update => update with {
            BranchInputs = update.BranchInputs is null ? null : new(update.BranchInputs, StringComparer.Ordinal) },
        ForkPresetToTargetsCommandDto fork when fork.Targets is not null => fork with { Targets = ClonePresetTargets(fork.Targets) },
        RemovePresetApplicationCommandDto remove => remove with { ApplicationIds = remove.ApplicationIds?.ToArray() },
        _ => command,
    };

    private Project? ExecutePresetApplicationCommand(Project before, ProjectCommandDto command,
        Func<ProjectCommandDto, StyleTemplate?> resolver, out BackendErrorResponse? error)
    {
        error = CheckPresetApplicationIntent(command);
        if (error is not null) return null;
        try
        {
            PreparedPresetApplicationsEdit prepared;
            switch (command)
            {
                case ApplyPresetApplicationCommandDto apply when apply.Targets is { Length: > 0 and <= 1000 } targets:
                    StyleTemplate? snapshot = resolver(apply);
                    if (snapshot is null) { error = MissingPresetSnapshot(); return null; }
                    ProjectEffectBinding[] bindings = ToBindings(before, targets);
                    prepared = PresetApplicationsEditUseCase.PrepareApply(Workspace, snapshot, bindings, apply.BranchInputs);
                    break;
                case UpdatePresetApplicationCommandDto update when !string.IsNullOrWhiteSpace(update.ApplicationId):
                    StyleTemplate? updateSnapshot = resolver(update);
                    if (updateSnapshot is null) { error = MissingPresetSnapshot(); return null; }
                    prepared = PresetApplicationsEditUseCase.PrepareUpdate(Workspace, updateSnapshot, [update.ApplicationId], update.BranchInputs);
                    break;
                case SetPresetApplicationEnabledCommandDto enabled when enabled.ApplicationId is { Length: > 0 } && enabled.Enabled is { } value:
                    prepared = PresetApplicationsEditUseCase.PrepareSetEnabled(Workspace, [enabled.ApplicationId], value);
                    break;
                case PatchRecipeOverrideCommandDto patch:
                    prepared = PresetApplicationsEditUseCase.PreparePatchRecipeOverride(Workspace, patch.ApplicationId, patch.RecipeId,
                        patch.Enabled, patch.ParametersJson is null ? null : EffectParameterOverrides.Parse(patch.ParametersJson));
                    break;
                case RestoreRecipeOverrideCommandDto restore:
                    prepared = PresetApplicationsEditUseCase.PrepareRestoreRecipeOverride(Workspace, restore.ApplicationId,
                        restore.RecipeId, restore.ParameterId);
                    break;
                case ForkPresetToTargetsCommandDto fork:
                    prepared = PresetApplicationsEditUseCase.PrepareForkToTargets(Workspace, fork.ApplicationId, ToBindings(before, fork.Targets));
                    break;
                case RemovePresetApplicationCommandDto remove when remove.ApplicationIds is { Length: > 0 } ids:
                    prepared = PresetApplicationsEditUseCase.PrepareRemove(Workspace, ids);
                    break;
                default:
                    error = new(BackendErrorCode.InvalidRequest, "模板分配命令字段不完整。", "command"); return null;
            }
            if (!prepared.Accepted)
            { error = new(BackendErrorCode.CommandRejected, prepared.Error ?? "模板分配命令被拒绝。", "command"); return null; }
            Project candidate = prepared.Result.Project;
            ValidatePresetApplicationsProjection(candidate, prepared.Changed
                ? checked(ProjectRevision + 1).ToString(CultureInfo.InvariantCulture) : RevisionText);
            if (prepared.Changed && command is PatchRecipeOverrideCommandDto patchCommand)
            {
                var item = candidate.PresetApplications.Items.Single(app => app.Id == patchCommand.ApplicationId);
                _ = ProjectRecipes(item, checked(ProjectRevision + 1).ToString(CultureInfo.InvariantCulture), CancellationToken.None);
            }
            ProjectChangeSetDto changes = prepared.Changed ? PresetChanges(before, candidate)
                : new([], [], [], [], false);
            if (changes.Areas.Contains("orchestration"))
                _ = BuildOrchestration(candidate, checked(ProjectRevision + 1).ToString(CultureInfo.InvariantCulture));
            ProjectCommandResponse upper = new(ProjectSessionId, RevisionText,
                prepared.Changed ? checked(ProjectRevision + 1).ToString(CultureInfo.InvariantCulture) : RevisionText,
                prepared.Changed, false, false, false, prepared.Changed ? command.Type : Workspace.UndoName,
                prepared.Changed ? null : Workspace.RedoName, changes,
                EventCursor: HostInstanceId + ":" + OwnerClientId + ":" + long.MaxValue.ToString(CultureInfo.InvariantCulture),
                PresetApplicationResult: PresetApplicationResult(command, before, candidate));
            if (JsonSerializer.SerializeToUtf8Bytes(BackendOperationResult<ProjectCommandResponse>.Success(upper)).Length > _branchReceiptMaxBytes)
                throw new ReadModelBudgetExceededException();
            if (MutationBlocked) { error = new(BackendErrorCode.SessionClosing, "工程会话正在关闭。", "command"); return null; }
            ProjectEditResult committed = PresetApplicationsEditUseCase.CommitPrepared(Workspace, prepared);
            if (!committed.Accepted)
            { error = new(BackendErrorCode.RevisionConflict, committed.Error ?? "模板分配提交时工程已变化。", "expectedRevision"); return null; }
            return committed.Project;
        }
        catch (ReadModelBudgetExceededException)
        { error = new(BackendErrorCode.ResourceTooLarge, "模板分配意图、完整新读投影或完整回执超过预算；工程未改变。", "command"); return null; }
        catch (JsonException ex)
        { error = new(BackendErrorCode.InvalidRequest, ex.Message, "command.targets"); return null; }
        catch (Exception ex) when (ex is ArgumentException or EffectPackageException)
        { error = new(BackendErrorCode.CommandRejected, ex.Message, "command"); return null; }
    }

    private static ProjectChangeSetDto PresetChanges(Project before, Project after)
    {
        // 根级预设预览在没有任何字幕时也需要刷新。
        var root = new ProjectEffectBinding(ProjectEffectBindingKind.Project);
        return HasTextBlockStyleProjection(after) || !Equals(before.PresetApplications.Find(root), after.PresetApplications.Find(root))
            ? new(["presetApplications", "orchestration", "renderInputs"], [], [], [], false)
            : new(["presetApplications", "renderInputs"], [], [], [], false);
    }

    private void ValidatePresetApplicationsProjection(Project candidate, string revision)
    {
        ReadModelBudget budget = new();
        budget.Text(ProjectSessionId, revision);
        ProjectPresetApplicationDto[] applications = [.. candidate.PresetApplications.Items.Select(item =>
            ProjectPresetApplication(item, candidate, budget))];
        _ = BoundedReadModel(new ProjectPresetApplicationsResponse(ProjectSessionId, revision, applications));
    }

    private static BackendErrorResponse MissingPresetSnapshot() =>
        new(BackendErrorCode.ResourceNotFound, "模板快照不存在或修订不匹配。", "command.templateRevision");

    // Core applications address one concrete object each; a multi-clip HTTP target is one atomic multi-select.
    private static ProjectEffectBinding[] ToBindings(Project project, IReadOnlyList<PresetApplicationTargetDto> targets)
    {
        List<ProjectEffectBinding> bindings = [];
        foreach (PresetApplicationTargetDto target in targets)
        {
            PresetApplicationTargetJsonConverter.Validate(target);
            int count = target.Kind == "clips" ? target.ClipIds!.Length : 1;
            if (count > 1000 - bindings.Count) throw new ArgumentException("应用目标数量必须在1至1000之间。", nameof(targets));
            if (target.Kind != "clips") { bindings.Add(ToBinding(target)); continue; }
            var program = project.LyricPresentation.FindProgram(target.BranchId!);
            if (program is null || target.ClipIds!.Any(id => !program.Clips.Any(clip => clip.Id == id)))
                throw new ArgumentException("展示片段不存在或不属于所指定的歌词分支。", nameof(targets));
            bindings.AddRange(target.ClipIds!.Select(id => new ProjectEffectBinding(ProjectEffectBindingKind.Clips, ids: [id])));
        }
        return [.. bindings];
    }

    private static ProjectEffectBinding ToBinding(PresetApplicationTargetDto target)
    {
        PresetApplicationTargetJsonConverter.Validate(target);
        return target.Kind switch
        {
            "project" => new(ProjectEffectBindingKind.Project),
            "branch" => new(ProjectEffectBindingKind.Branch, target.BranchId),
            "line" => new(ProjectEffectBindingKind.Lines, ids: [target.LineId!]),
            "token" => new(ProjectEffectBindingKind.Tokens, ids: [target.TokenId!]),
            "node" => new(ProjectEffectBindingKind.Node, target.NodeId, includeDescendants: target.IncludeDescendants!.Value),
            _ => throw new ArgumentException("不支持的预设目标。", nameof(target)),
        };
    }
    private sealed class PresetIntentBudgetExceededException : Exception;

    private sealed class PresetIntentStream : Stream
    {
        private long _length;
        public override bool CanRead => false;
        public override bool CanSeek => false;
        public override bool CanWrite => true;
        public override long Length => _length;
        public override long Position { get => _length; set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override void Write(byte[] buffer, int offset, int count) => Write(buffer.AsSpan(offset, count));
        public override void Write(ReadOnlySpan<byte> buffer)
        {
            if (buffer.Length > PresetApplicationLimits.MaxIntentBytes - _length) throw new PresetIntentBudgetExceededException();
            _length += buffer.Length;
        }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
    }

}
