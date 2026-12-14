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
    /// <summary>固定作者与工坊试样时长（5 秒，包含入场、逐字演唱与退场缓冲），单位微秒。</summary>
    public const long DurationUs = 5_000_000;

    /// <summary>固定日文汉字+注音歌词、前奏、布局和自有媒体的试样工程。</summary>
    public static Project WorkshopScene(bool multiLine, TemplateSampleResources? resources)
    {
        static LyricLine Line(string id, string text, long start, long end, string prefix,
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
        // 单行：0.5s 入场起势 -> 0.5s~3.5s 逐字演唱 -> 3.5s~5.0s 退场缓冲。
        // 多行（左上/右下双槽交错）：0.4s 起左上方第 1 句与右下方第 2 句同屏交错亮相，
        // 1.9s 左上方第 1 句退场后第 3 句于 2.1s 接替左上方，右下方第 2 句 2.1s~3.2s 演唱（含 0.5s 前奏），
        // 3.2s~4.3s 左上方第 3 句演唱，4.3s~5.0s 完整退场。
        var first = Line("sample", "桜舞う夜空", multiLine ? 400_000 : 500_000, multiLine ? 1_900_000 : 3_500_000, "s",
            (0, "さくら"), (1, "ま"), (3, "よ"), (4, "ぞら"));
        LyricLine[] lines = multiLine
            ? [
                first,
                Line("repeat", "光る光る", 2_100_000, 3_200_000, "r", (0, "ひか"), (2, "ひか")),
                Line("last", "未来の空", 3_200_000, 4_300_000, "l", (0, "み"), (1, "らい"), (3, "そら")),
            ]
            : [first];
        var project = Project.Create("template-preview", Composition.Create(640, 360, FrameRate.Fps30,
            backgroundColor: new(24, 31, 48), outputDurationUs: DurationUs), LyricsDocument.Create(lines));
        var tree = project.LyricPresentation.WithDefaultPrograms(project.Lyrics);
        if (multiLine)
        {
            string branchId = project.Lyrics.Branches[0].Id;
            tree = tree.SetBranch(new()
            {
                BranchId = branchId,
                SlotSequenceProfile = new()
                {
                    RevealMode = SlotRevealMode.TimeAfterPreviousStart,
                    RevealDelayUs = 0,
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
        }
        tree = tree with { Programs = [tree.Programs[0] with
        { Clips = [new LyricDisplayClip { Id = "sample-clip", ContainerId = tree.Programs[0].DefaultContainerId,
            LineIds = [.. lines.Select(line => line.Id)] }] }] };
        if (multiLine)
        {
            tree = tree with { Programs = [tree.Programs[0] with
            {
                LeadIns = [new LyricLeadIn { Id = "sample-cue", TargetLineId = "repeat", DurationUs = 500_000 }],
            }] };
        }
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

    /// <summary>正式应用投影，重应用保留试样身份及种子。</summary>
    public static Project ApplyWorkshop(Project scene, StyleTemplate template, TemplateSampleTarget target, Project? previous)
    {
        // 工坊身份与种子仅用于固定试样；不复制工程应用身份，也不在每次输入时重新抽取随机数。
        if (previous is not null) scene = scene with
        { PresetApplications = new(previous.PresetApplications.Items.Where(item => item.Target.Equals(target.Binding))) };
        var inputs = template.EffectRecipes.Where(recipe => recipe.BranchInput is not null)
            .Select(recipe => recipe.BranchInput!).Distinct().ToDictionary(name => name, _ => scene.Lyrics.Branches[0].Id);
        if (!PresetApplicationsEditor.TryApply(scene, template, [target.Binding], inputs, out Project applied, out string reason))
            throw new ArgumentException(reason);
        // 正式应用给新实例抽 Guid 身份与随机种子；试样每次捕获都从空场景应用，若沿用会让同一草稿／模板
        // 每次刷新的随机取值（粒子散布等）都不同。改为按配方与绑定次序的固定身份，种子取配方固定种子或试样种子。
        return PresetApplicationsEditor.Replace(applied, new(applied.PresetApplications.Items
            .Select(item => item.Target.Equals(target.Binding) ? Fixed(item) : item)));
    }

    private static PresetApplication Fixed(PresetApplication application) => new(WorkshopApplicationId, application.Target,
        application.Snapshot, application.Identities.Select((identity, index) => new PresetEffectIdentity(identity.RecipeId,
            identity.Binding, WorkshopInstancePrefix + index.ToString(CultureInfo.InvariantCulture),
            application.Snapshot.EffectRecipes.First(recipe => recipe.RecipeId == identity.RecipeId).FixedSeed ?? ScriptSampleBuilder.Seed,
            identity.Enabled)), application.BranchInputs, application.Enabled);

    private const string WorkshopApplicationId = "preset:workshop-sample", WorkshopInstancePrefix = "fx:workshop-sample-";
}
