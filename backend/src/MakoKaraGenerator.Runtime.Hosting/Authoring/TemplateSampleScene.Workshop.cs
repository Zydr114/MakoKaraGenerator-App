using System.Collections.Immutable;
using System.Globalization;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Runtime.Hosting.Authoring;

/// <summary>自有媒体路径和已接受分析，不读取当前工程。</summary>
public sealed record TemplateSampleResources(string AudioPath, string BackgroundPath, ProjectAudioAnalysis? AudioAnalysis);
/// <summary>稳定试样身份与绑定，显示文本由UI提供。</summary>
public sealed record TemplateSampleTarget(string Key, ProjectEffectBinding Binding);

public static partial class TemplateSampleScene
{
    /// <summary>固定作者与工坊试样逻辑画布宽度。</summary>
    public const int CanvasWidth = 1920;
    /// <summary>固定作者与工坊试样逻辑画布高度。</summary>
    public const int CanvasHeight = 1080;
    /// <summary>固定作者与工坊试样时长（5 秒，包含入场、逐字演唱与退场缓冲），单位微秒。</summary>
    public const long DurationUs = 5_000_000;

    /// <summary>固定日文汉字+注音歌词、前奏、布局和自有媒体的试样工程；单行与双行样本彼此独立。</summary>
    public static Project WorkshopScene(bool multiLine, TemplateSampleResources? resources,
        IReadOnlyList<RgbaColor>? simulatedColors = null)
    {
        Project scene = multiLine ? BuildMultiLineScene(resources) : BuildSingleLineScene(resources);
        if (simulatedColors is null or { Count: 0 }) return scene;
        var performers = simulatedColors.Select((color, index) => PerformerDefinition.Create(
            $"p{index + 1}", $"演唱者 {index + 1}", color)).ToImmutableArray();
        var ids = performers.Select(p => p.Id).ToImmutableArray();
        var branch = scene.Lyrics.Branches[0];
        return scene with
        {
            Performers = performers,
            Lyrics = scene.Lyrics.ReplaceBranch(branch with { Lines = [.. branch.Lines.Select((line, i) =>
                line with { PerformerIds = multiLine && i == 0 ? [ids[0]] : ids })] }),
        };
    }

    private static LyricLine CreateSampleLine(string id, string text, long start, long end, string prefix,
        params (int TokenIndex, string RubyText)[] rubies)
    {
        var tokens = text.Select((character, index) => LyricToken.Create(prefix + index, character.ToString(),
            new(start + (end - start) * index / text.Length, start + (end - start) * (index + 1) / text.Length), TimingStatus.Edited));
        var annotations = rubies.Select((entry, index) =>
            RubyAnnotation.Create($"{id}-ruby-{index}", prefix + entry.TokenIndex, entry.RubyText)).ToArray();
        return LyricLine.Create(id, text, new(start, end), TimingStatus.Edited, tokens) with
        {
            RubyAnnotations = [.. annotations],
        };
    }

    /// <summary>单行样本：0.5s 入场起势 -> 0.5s~3.5s 逐字演唱 -> 3.5s~5.0s 退场缓冲。</summary>
    private static Project BuildSingleLineScene(TemplateSampleResources? resources)
    {
        var line = CreateSampleLine("sample", "桜舞う夜空", 500_000, 3_500_000, "s",
            (0, "さくら"), (1, "ま"), (3, "よ"), (4, "ぞら"));
        var project = Project.Create("template-preview", Composition.Create(CanvasWidth, CanvasHeight, FrameRate.Fps30,
            backgroundColor: new(24, 31, 48), outputDurationUs: DurationUs), LyricsDocument.Create([line]));
        var tree = project.LyricPresentation.WithDefaultPrograms(project.Lyrics);
        tree = tree with { Programs = [tree.Programs[0] with
        { Clips = [new LyricDisplayClip { Id = "sample-clip", ContainerId = tree.Programs[0].DefaultContainerId,
            LineIds = [line.Id] }] }] };
        return project with { LyricPresentation = tree, AudioPath = resources?.AudioPath, AudioAnalysis = resources?.AudioAnalysis,
            Background = resources is null ? BackgroundSource.Color : BackgroundSource.ForImage(resources.BackgroundPath, BackgroundFit.Cover) };
    }

    /// <summary>
    /// 双行样本（与单行独立）：左上方一行（前奏 + 第一句正文）与右下方一行（第二句正文）交错同屏。
    /// 0.4s 两句同步入场，0.4s~1.2s 第一句前奏提示，1.2s~2.7s 第一句演唱，2.7s~4.2s 第二句演唱，4.2s~5.0s 退场缓冲。
    /// </summary>
    private static Project BuildMultiLineScene(TemplateSampleResources? resources)
    {
        LyricLine[] lines =
        [
            CreateSampleLine("sample", "桜舞う夜空", 1_200_000, 2_700_000, "s", (0, "さくら"), (1, "ま"), (3, "よ"), (4, "ぞら")),
            CreateSampleLine("repeat", "光る未来", 2_700_000, 4_200_000, "r", (0, "ひか"), (2, "み"), (3, "らい")),
        ];
        var project = Project.Create("template-preview", Composition.Create(CanvasWidth, CanvasHeight, FrameRate.Fps30,
            backgroundColor: new(24, 31, 48), outputDurationUs: DurationUs), LyricsDocument.Create(lines));
        string branchId = project.Lyrics.Branches[0].Id;
        var tree = project.LyricPresentation.WithDefaultPrograms(project.Lyrics).SetBranch(new()
        {
            BranchId = branchId,
            SlotSequenceProfile = new()
            {
                RevealMode = SlotRevealMode.LeadBeforeNextStart,
                RevealLeadUs = 2_300_000,
                MaxVisibleLines = 2,
                ConflictPolicy = SlotConflictPolicy.QueueUntilSlotFree,
                RetentionPolicy = SlotRetentionPolicy.UntilLineEnd,
                Slots =
                [
                    SlotSequenceSlot.Create("upper-left",
                        ScenePlacement.Create(NormalizedPosition.Create(0.10d, 0.34d), ScenePlacementAnchor.LeftCenter)),
                    SlotSequenceSlot.Create("lower-right",
                        ScenePlacement.Create(NormalizedPosition.Create(0.90d, 0.68d), ScenePlacementAnchor.RightCenter)),
                ],
            },
        });
        tree = tree with { Programs = [tree.Programs[0] with
        {
            Clips = [new LyricDisplayClip
            {
                Id = "sample-clip",
                ContainerId = tree.Programs[0].DefaultContainerId,
                LineIds = [.. lines.Select(line => line.Id)],
                ScheduleContext = new() { LineIds = [.. lines.Select(line => line.Id)], IsDefaultSegment = true },
            }],
            LeadIns = [new LyricLeadIn { Id = "sample-cue", TargetLineId = "sample", DurationUs = 800_000 }],
        }] };
        return project with { LyricPresentation = tree, AudioPath = resources?.AudioPath, AudioAnalysis = resources?.AudioAnalysis,
            Background = resources is null ? BackgroundSource.Color : BackgroundSource.ForImage(resources.BackgroundPath, BackgroundFit.Cover) };
    }

    /// <summary>按正式预设写权筛选真实试样对象。</summary>
    public static TemplateSampleTarget[] Targets(Project scene, StyleTemplate template)
    {
        string branch = scene.Lyrics.Branches[0].Id;
        TemplateSampleTarget[] candidates = [
            new("line", new(ProjectEffectBindingKind.Lines, ids: ["sample"])),
            new("project", new(ProjectEffectBindingKind.Project)),
            new("branch", new(ProjectEffectBindingKind.Branch, branch)),
            new("token", new(ProjectEffectBindingKind.Tokens, ids: ["s1"])),
            new("clip", new(ProjectEffectBindingKind.Clips, ids: ["sample-clip"])),
            new("group", new(ProjectEffectBindingKind.Node, scene.LyricPresentation.Programs[0].RootContainerId, includeDescendants: true)),
        ];
        return [.. candidates.Where(target => PresetApplicationTargets.CanApply(scene, template, target.Binding, out _))];
    }

    /// <summary>正式应用投影，重应用保留试样身份及种子；选择整行目标时覆盖当前样本内的全部行。</summary>
    public static Project ApplyWorkshop(Project scene, StyleTemplate template, TemplateSampleTarget target, Project? previous)
    {
        ProjectEffectBinding[] bindings = target.Binding.Kind == ProjectEffectBindingKind.Lines
            ? [.. scene.Lyrics.Lines.Select(line => new ProjectEffectBinding(ProjectEffectBindingKind.Lines, ids: [line.Id]))]
            : [target.Binding];
        // 工坊身份与种子仅用于固定试样；不复制工程应用身份，也不在每次输入时重新抽取随机数。
        if (previous is not null) scene = scene with
        { PresetApplications = new(previous.PresetApplications.Items.Where(item => bindings.Any(binding => item.Target.Equals(binding)))) };
        var inputs = template.EffectRecipes.Where(recipe => recipe.BranchInput is not null)
            .Select(recipe => recipe.BranchInput!).Distinct().ToDictionary(name => name, _ => scene.Lyrics.Branches[0].Id);
        if (!PresetApplicationsEditor.TryApply(scene, template, bindings, inputs, out Project applied, out string reason))
            throw new ArgumentException(reason);
        // 正式应用给新实例抽 Guid 身份与随机种子；试样每次捕获都从空场景应用，若沿用会让同一草稿／模板
        // 每次刷新的随机取值（粒子散布等）都不同。改为按应用与配方次序的固定身份，种子取配方固定种子或试样种子。
        int appOrder = 0;
        return PresetApplicationsEditor.Replace(applied, new(applied.PresetApplications.Items
            .Select(item => bindings.Any(binding => item.Target.Equals(binding)) ? Fixed(item, appOrder++) : item)));
    }

    private static PresetApplication Fixed(PresetApplication application, int applicationIndex)
    {
        string appId = applicationIndex == 0
            ? WorkshopApplicationId
            : WorkshopApplicationId + "-" + applicationIndex.ToString(CultureInfo.InvariantCulture);
        string instancePrefix = applicationIndex == 0
            ? WorkshopInstancePrefix
            : WorkshopInstancePrefix + applicationIndex.ToString(CultureInfo.InvariantCulture) + "-";
        return new(appId, application.Target,
            application.Snapshot, application.Identities.Select((identity, index) => new PresetEffectIdentity(identity.RecipeId,
                identity.Binding, instancePrefix + index.ToString(CultureInfo.InvariantCulture),
                application.Snapshot.EffectRecipes.First(recipe => recipe.RecipeId == identity.RecipeId).FixedSeed ?? ScriptSampleBuilder.Seed,
                identity.Enabled)), application.BranchInputs, application.Enabled);
    }

    private const string WorkshopApplicationId = "preset:workshop-sample", WorkshopInstancePrefix = "fx:workshop-sample-";
}
