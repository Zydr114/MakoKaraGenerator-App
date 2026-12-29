using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Lyrics;

namespace MakoKaraGenerator.Core.Persistence;

internal static partial class ProjectDtoMapper
{
    private static LyricPresentationDto ToDto(LyricPresentationDefinition tree) => new()
    {
        SongFields = [.. tree.SongFields.Select(field => new SongFieldDto(field.Id, field.Name, field.Value))],
        Nodes = [.. tree.Nodes.Select(node => new SceneContainerDto { Id = node.Id, Name = node.Name, ParentId = node.ParentId,
            TextBlock = ToDto(node.TextBlock), StyleOverride = ToDto(node.StyleOverride), Placement = ToDto(node.Placement), ReferenceWidthRatio = node.ReferenceRect.WidthRatio,
            ReferenceHeightRatio = node.ReferenceRect.HeightRatio, Layout = node.Layout is not { } layout ? null : new()
            { Kind = layout.Kind.ToString(), Stack = ToDto(layout.Stack), DefaultPlacement = ToDto(layout.DefaultPlacement), SafeArea = ToDto(layout.SafeArea),
                MaxWidthRatio = layout.MaxWidthRatio, SlotIds = [.. layout.SlotIds], SlotAnimation = ToDto(layout.SlotAnimation) } })],
        Programs = [.. tree.Programs.Select(program => new LyricDisplayProgramDto { Id = program.Id, BranchId = program.BranchId,
            RootContainerId = program.RootContainerId, DefaultContainerId = program.DefaultContainerId,
            Paragraphs = program.Paragraphs is { } settings
                ? new() { GapThresholdUs = settings.GapThresholdUs, LeadUs = settings.LeadUs } : null,
            AnimationPolicy = program.AnimationPolicy?.ToString(), Clips = [.. program.Clips.Select(clip => new LyricDisplayClipDto
            { Id = clip.Id, Name = clip.Name, LineIds = [.. clip.LineIds], ContainerId = clip.ContainerId,
                StyleOverride = ToDto(clip.StyleOverride),
                ScheduleContext = clip.ScheduleContext is null ? null : new() { LineIds = [.. clip.ScheduleContext.LineIds], IsDefaultSegment = clip.ScheduleContext.IsDefaultSegment,
                    PreviousLineId = clip.ScheduleContext.PreviousLineId, NextLineId = clip.ScheduleContext.NextLineId } })],
            LeadInStyle = ToDto(program.LeadInStyle), LeadIns = [.. program.LeadIns.Select(ToDto)], LeadInGeneration = ToDto(program.LeadInGeneration) })],
        LineOverrides = [.. tree.LineOverrides.Select(line => new LinePresentationDto { BranchId = line.BranchId, LineId = line.LineId,
            LocalTransform = line.LocalTransform is not { } local ? null : new() { OffsetXRatio = local.OffsetXRatio,
                OffsetYRatio = local.OffsetYRatio, RotationDegrees = local.RotationDegrees, Scale = local.Scale } })],
    };

    internal static LyricPresentationDefinition MapPresentation(LyricPresentationDto? dto, List<ProjectIssue> issues)
    {
        if (dto?.SongFields is null || dto.Nodes is null || dto.Programs is null || dto.LineOverrides is null)
        {
            DiagnosticList.Add(issues, DiagnosticCode.InvalidDisplayProgram, IssueSeverity.Error,
                "缺少歌曲信息、通用展示树、显示程序或行覆盖集合。", "project.lyricPresentation");
            return LyricPresentationDefinition.Empty;
        }
        return new()
        {
            SongFields = [.. dto.SongFields.Select(field => field is null ? new SongField("", "", "") : new SongField(field.Id, field.Name, field.Value))],
            Nodes = [.. dto.Nodes.Select((node, index) => new SceneContainerDefinition { Id = node.Id ?? string.Empty, Name = node.Name, ParentId = node.ParentId,
                TextBlock = MapTextBlock(node.TextBlock, $"lyricPresentation.nodes[{index}].textBlock", issues),
                StyleOverride = MapStyleOverride(node.StyleOverride, $"lyricPresentation.nodes.{node.Id}.styleOverride", issues),
                Placement = MapRequiredPlacement(node.Placement, $"project.lyricPresentation.nodes[{index}].placement", issues),
                ReferenceRect = new(node.ReferenceWidthRatio, node.ReferenceHeightRatio), Layout = node.Layout is not { } layout ? null : new()
                { Kind = ParseBranchEnum<LyricContainerLayoutKind>(layout.Kind), Stack = MapStack(layout.Stack), DefaultPlacement = MapPlacement(layout.DefaultPlacement, "project.lyricPresentation.nodes.layout.defaultPlacement", issues),
                    SafeArea = MapSafeArea(layout.SafeArea), MaxWidthRatio = layout.MaxWidthRatio, SlotIds = layout.SlotIds is null ? [] : [.. layout.SlotIds],
                    SlotAnimation = MapSlotAnimation(layout.SlotAnimation) } })],
            Programs = [.. dto.Programs.Select(program => new LyricDisplayProgram { Id = program.Id ?? string.Empty, BranchId = program.BranchId ?? string.Empty,
                RootContainerId = program.RootContainerId ?? string.Empty, DefaultContainerId = program.DefaultContainerId ?? string.Empty,
                Paragraphs = program.Paragraphs is { } settings
                    ? new() { GapThresholdUs = settings.GapThresholdUs, LeadUs = settings.LeadUs } : null,
                AnimationPolicy = program.AnimationPolicy is null ? null : ParseBranchEnum<LyricBranchAnimationPolicy>(program.AnimationPolicy),
                Clips = program.Clips is null ? [] : [.. program.Clips.Select(clip => new LyricDisplayClip
                { Id = clip.Id ?? string.Empty, Name = clip.Name, LineIds = clip.LineIds is null ? [] : [.. clip.LineIds], ContainerId = clip.ContainerId ?? string.Empty,
                    StyleOverride = MapStyleOverride(clip.StyleOverride, $"lyricPresentation.programs.{program.Id}.clips.{clip.Id}.styleOverride", issues),
                    ScheduleContext = clip.ScheduleContext is null ? null : new() { LineIds = clip.ScheduleContext.LineIds is null ? [] : [.. clip.ScheduleContext.LineIds],
                        IsDefaultSegment = clip.ScheduleContext.IsDefaultSegment, PreviousLineId = clip.ScheduleContext.PreviousLineId, NextLineId = clip.ScheduleContext.NextLineId } })],
                LeadInStyle = program.LeadInStyle is { } style
                    ? MapLeadInStyle(style, $"project.lyricPresentation.programs[{program.Id}].leadInStyle", issues)
                    : LeadInStyleSpec.Default,
                LeadIns = program.LeadIns is null ? [] : [.. program.LeadIns.Select(cue => MapLeadIn(cue, program.Id ?? string.Empty, issues))],
                LeadInGeneration = MapGeneration(program.LeadInGeneration) })],
            LineOverrides = [.. dto.LineOverrides.Select(line => new LyricLinePresentation { BranchId = line.BranchId ?? string.Empty, LineId = line.LineId ?? string.Empty,
                LocalTransform = line.LocalTransform is not { } local ? null : new() { OffsetXRatio = local.OffsetXRatio,
                    OffsetYRatio = local.OffsetYRatio, RotationDegrees = local.RotationDegrees, Scale = local.Scale } })],
        };
    }

}
