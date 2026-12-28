using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSession
{
    internal Task<BackendOperationResult<ProjectOrchestrationResponse>> ReadOrchestrationAsync(
        string? expectedRevision, CancellationToken cancellationToken) => ReadModelAsync(expectedRevision, () =>
        {
            return BuildOrchestration(Workspace.Project, RevisionText);
        }, cancellationToken, "orchestration");

    private BackendOperationResult<ProjectOrchestrationResponse> BuildOrchestration(Project project, string revision)
    {
            // Branch edits may legitimately add a source without materializing its default
            // program yet. The read model exposes that deterministic implicit program while
            // keeping the projection read-only; writers materialize it only when a command
            // actually changes the program.
            var presentation = project.LyricPresentation.WithDefaultPrograms(project.Lyrics);
            ReadModelBudget budget = new();
            budget.Text(ProjectSessionId, revision);
            var resolver = new PresetStyleResolver(project.StyleOverride, project.Lyrics, project.PresetApplications, presentation);
            var templates = TextBlockPresets.Keys.ToDictionary(key => key, key => TextBlockPresets.Create(key, project.Composition.CanvasHeight));
            var inheritable = presentation.Nodes.Where(node => node.StyleOverride is not null).Select(node => node.Id)
                .Concat(project.PresetApplications.Items.Where(item => item.Enabled && item.Target.Kind == ProjectEffectBindingKind.Node
                    && item.Target.IncludeDescendants).Select(item => item.Target.Id!)).ToHashSet(StringComparer.Ordinal);
            Dictionary<string, LyricStyle> ResolvePresets(IReadOnlyList<string>? path) =>
                templates.ToDictionary(pair => pair.Key, pair => resolver.ResolveTextBlockPreset(pair.Value, path).Style);
            TextBlockPresetStylesDto ProjectPresets(Dictionary<string, LyricStyle> styles) => new(
                ProjectCanonicalStyle(styles["intro"], budget), ProjectCanonicalStyle(styles["corner"], budget),
                ProjectCanonicalStyle(styles["credits"], budget), ProjectCanonicalStyle(styles["blank"], budget));
            var root = ResolvePresets(null);
            TextBlockPresetStylesDto? StackPresets(SceneContainerDefinition node)
            {
                if (node.Layout?.Kind != LyricContainerLayoutKind.Stack || inheritable.Count == 0) return null;
                var path = StyleNodePath(presentation, node.Id);
                if (!path.Any(inheritable.Contains)) return null;
                var styles = ResolvePresets(path);
                return styles.All(pair => root[pair.Key] == pair.Value) ? null : ProjectPresets(styles);
            }
            ProjectOrchestrationNodeDto[] nodes = [.. presentation.Nodes.Select(node =>
                ProjectNode(node, budget, project, presentation, resolver, StackPresets(node)))];
            ProjectOrchestrationProgramDto[] programs = [.. presentation.Programs.Select(program =>
            {
                string? recognized = BasicLayoutOperation.Recognize(presentation, program.DefaultContainerId)?.ToString();
                budget.Item(); budget.Text(program.Id, program.BranchId, program.RootContainerId, program.DefaultContainerId, recognized);
                if (program.Paragraphs is not null) budget.Item();
                ProjectOrchestrationClipDto[] clips = [.. program.Clips.Select(clip => ProjectClip(clip, budget))];
                return new ProjectOrchestrationProgramDto(program.Id, program.BranchId, program.RootContainerId,
                    program.DefaultContainerId, program.AnimationPolicy?.ToString(),
                    recognized, clips, [.. program.LeadIns.Select(cue => ProjectLeadIn(project, program, cue, budget))],
                    ProjectGenerationSettings(program.LeadInGeneration, budget), ProjectLeadInStyle(program.LeadInStyle, budget),
                    ProjectParagraphs(program.Paragraphs));
            })];
            budget.Item();
            budget.Item(presentation.SongFields.Length);
            SongFieldDto[] fields = [.. presentation.SongFields.Select(field =>
            {
                budget.Text(field.Id, field.Name, field.Value);
                return new SongFieldDto(field.Id, field.Name, field.Value);
            })];
            TextBlockRangeDto Range(TextBlockTimeMode mode)
            {
                var range = TextBlockResolver.ResolveBaseTime(new() { Mode = mode }, project.Lyrics, presentation, project.Composition, AudioDurationUs);
                return new(Us(range.StartUs), Us(range.EndUs), range.Warning);
            }
            return BoundedReadModel(new ProjectOrchestrationResponse(ProjectSessionId, revision, nodes, programs, fields,
                new(Range(TextBlockTimeMode.BeforeFirstVisible), Range(TextBlockTimeMode.BeforeFirstSung),
                    Range(TextBlockTimeMode.FullDuration), Range(TextBlockTimeMode.AfterLastSung)),
                ProjectPresets(root)));
    }

    private ProjectOrchestrationNodeDto ProjectNode(SceneContainerDefinition node, ReadModelBudget budget,
        Project project, LyricPresentationDefinition presentation, PresetStyleResolver resolver,
        TextBlockPresetStylesDto? newTextBlockPresetStyles)
    {
        budget.Item(); budget.Text(node.Id, node.Name, node.ParentId);
        ProjectOrchestrationLayoutDto? layout = null;
        if (node.Layout is { } value)
        {
            budget.Item(value.SlotIds.Length); foreach (var id in value.SlotIds) budget.Text(id);
            if (value.SlotAnimation is { } animation)
            {
                budget.Item();
                budget.Text(animation.RevealMode.ToString(), animation.ConflictPolicy.ToString(), animation.RetentionPolicy.ToString());
            }
            layout = new(value.Kind.ToString(), value.DefaultPlacement is null ? null : Placement(value.DefaultPlacement),
                new(value.SafeArea.Left, value.SafeArea.Top, value.SafeArea.Right, value.SafeArea.Bottom), value.MaxWidthRatio,
                value.SlotIds.ToArray(), value.SlotAnimation is null ? null : ProjectSlotAnimation(value.SlotAnimation),
                value.Stack is null ? null : ProjectStack(value.Stack));
        }
        return new(node.Id, node.Name, node.ParentId, Placement(node.Placement),
            new(node.ReferenceRect.WidthRatio, node.ReferenceRect.HeightRatio), layout,
            node.TextBlock is null ? null : ProjectTextBlock(node.TextBlock, node.StyleOverride, budget),
            node.TextBlock is null ? null : BlockRange(node.TextBlock.Timing, project, presentation),
            node.TextBlock is null ? null : ProjectCanonicalStyle(
                resolver.ResolveTextBlock(StyleNodePath(presentation, node.Id), includeNodeOverride: false).Style, budget),
            newTextBlockPresetStyles);
    }

    private static ProjectOrchestrationLeadInDto ProjectLeadIn(Project project, LyricDisplayProgram program, LyricLeadIn cue, ReadModelBudget budget)
    {
        budget.Item(); budget.Text(cue.Id, cue.Name, cue.TargetLineId);
        var line = project.Lyrics.Branches.FirstOrDefault(branch => branch.Id == program.BranchId)?.Lines.FirstOrDefault(line => line.Id == cue.TargetLineId);
        var range = line is null ? null : LeadInTiming.ActiveRange(line, cue.DurationUs, cue.ResolveStyle(program).Animation);
        return new(cue.Id, cue.Name, cue.Enabled, cue.TargetLineId,
            Us(cue.DurationUs), cue.Origin.ToString(),
            range is { } start ? Us(start.StartUs) : null, range is { } active ? Us(active.EndUs) : null,
            cue.StyleOverride is { } style ? ProjectLeadInStyle(style, budget) : null);
    }

    private static ProjectOrchestrationPlacementDto Placement(ScenePlacement value) =>
        new(value.Position.X, value.Position.Y, value.Anchor.ToString(), value.RotationDegrees, value.Scale);

    private static ProjectOrchestrationClipDto ProjectClip(LyricDisplayClip clip, ReadModelBudget budget)
    {
        budget.Item(clip.LineIds.Length + 1); budget.Text(clip.Id, clip.Name, clip.ContainerId);
        foreach (string lineId in clip.LineIds) budget.Text(lineId);
        ProjectOrchestrationClipScheduleContextDto? context = null;
        if (clip.ScheduleContext is { } value)
        {
            context = new(value.LineIds.ToArray(), value.IsDefaultSegment, value.PreviousLineId, value.NextLineId);
            budget.Item(value.LineIds.Length + 1); budget.Text(value.PreviousLineId, value.NextLineId);
            foreach (string lineId in value.LineIds) budget.Text(lineId);
        }
        return new(clip.Id, clip.Name, clip.LineIds.ToArray(), clip.ContainerId, context);
    }
}
