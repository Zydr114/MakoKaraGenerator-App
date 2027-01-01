using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Lyrics.Import;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.MkfxCli.Cli;

namespace MakoKaraGenerator.MkfxCli.Verification;

internal static class DemoScene
{
    internal const string Preset = "tori";
    private static readonly Lazy<LyricLine[]> Source = new(() =>
    {
        using var stream = typeof(DemoScene).Assembly.GetManifestResourceStream("MkfxCli.Assets.tori.kasuga.txt")
            ?? throw new InvalidOperationException("缺少内置春日向歌词。");
        var result = new KasugaRubyImporter().Import(stream, new() { FileName = "tori.txt", Language = "ja" });
        return result.Document.Lines.ToArray();
    });

    internal static string? ParseLayout(string? layout) => layout?.ToLowerInvariant() switch
    {
        null => null,
        "single" => "single",
        "double" => "double",
        "both" => "both",
        _ => throw new CliUsageException($"未知布局 {layout}，可选 single、double、both。"),
    };

    internal static IReadOnlyList<CustomLineConfig>? CustomLines(FixtureConfig fixture, VariantConfig variant) =>
        variant.HasCustomLinesOverride ? variant.CustomLinesOverride :
        variant.PresetOverride is not null ? null : fixture.CustomLines;

    internal static bool IsDemo(FixtureConfig fixture, VariantConfig variant) =>
        CustomLines(fixture, variant) is not { Count: > 0 } &&
        string.Equals(variant.PresetOverride ?? fixture.Preset, Preset, StringComparison.OrdinalIgnoreCase);

    // 不强制改变旧歌词或用户自定义场景的布局、取样或时间窗。
    internal static VariantConfig[] Expand(FixtureConfig fixture, VariantConfig variant, string? option, long exitUs)
    {
        bool demo = IsDemo(fixture, variant);
        string layout = ParseLayout(option) ?? variant.Layout ?? fixture.Layout ?? (demo ? "double" : "auto");
        return layout == "both" ? [Resolve("double"), Resolve("single")] : [Resolve(layout)];

        VariantConfig Resolve(string selected)
        {
            var resolved = variant with { Layout = selected };
            if (!demo) return resolved;
            var lyrics = Lines(selected, true);
            long end = lyrics[^1].Time!.Value.EndUs;
            long[] times = selected == "single"
                ? [2_220_000, 3_740_000, 5_120_000, 6_480_000, 7_520_000]
                : [2_220_000, 3_200_000, 4_240_000, 5_480_000, 7_060_000];
            times = exitUs > 0
                ? [.. times, end + Math.Min(300_000, exitUs / 2)]
                : [.. times.Append(selected == "single" ? 2_920_000L : 4_640_000L).Order()];
            // 默认歌词已经有注音，额外的 with-ruby 场景专门检视每个多段注音的内部时刻。
            if (variant.SampleRubySegments)
            {
                times = [.. lyrics.SelectMany(l => l.RubyAnnotations).Where(r => r.Segments.Length > 1)
                    .SelectMany(r => r.Segments).Select(s => s.Time!.Value)
                    .Select(t => (t.StartUs + t.EndUs) / 2).Distinct().Order()];
            }
            var preview = variant.Preview;
            long start = preview?.StartMs ?? 1800;
            return resolved with
            {
                TimesUs = variant.ExplicitTimes ? variant.TimesUs : times,
                Preview = new(start, preview?.DurationMs ?? Math.Max(1, (end + exitUs) / 1000 + 150 - start),
                    preview?.CoverMs ?? (preview?.StartMs == null && preview?.DurationMs == null
                        ? selected == "single" ? 5050 : 3850 : null), preview?.Background),
            };
        }
    }

    // 整段平移到 2 s，保留行间距、原字时长、分段 Ruby 和所属 token。
    internal static LyricLine[] Lines(string layout, bool ruby)
    {
        var lines = layout == "single" ? Source.Value[2..3] : Source.Value[..2];
        long delta = 2_000_000 - lines[0].Time!.Value.StartUs;
        return [.. lines.Select(line => line with
        {
            Time = line.Time?.Shift(delta),
            Tokens = [.. line.Tokens.Select(token => token with { Time = token.Time?.Shift(delta) })],
            RubyAnnotations = !ruby ? [] : [.. line.RubyAnnotations.Select(annotation => annotation with
            {
                Segments = [.. annotation.Segments.Select(segment => segment with { Time = segment.Time?.Shift(delta) })],
            })],
        })];
    }

    internal static Project Arrange(Project project, string layout)
    {
        if (layout == "auto") return project;
        var branch = project.Lyrics.Branches[0];
        var tree = project.LyricPresentation.WithDefaultPrograms(project.Lyrics).SetBranch(new()
        {
            BranchId = branch.Id,
            SlotSequenceProfile = layout == "single" ? new()
            {
                MaxVisibleLines = 1,
                RevealProgress = 1,
                Slots = [SlotSequenceSlot.Create("center", ScenePlacement.Default)],
            } : new()
            {
                RevealMode = SlotRevealMode.LeadBeforeNextStart,
                RevealLeadUs = 2_460_000,
                Slots =
                [
                    SlotSequenceSlot.Create("upper-left", ScenePlacement.Create(new(.10, .34), ScenePlacementAnchor.LeftCenter)),
                    SlotSequenceSlot.Create("lower-right", ScenePlacement.Create(new(.90, .68), ScenePlacementAnchor.RightCenter)),
                ],
            },
        });
        var program = tree.Programs[0];
        var ids = branch.Lines.Select(line => line.Id).ToImmutableArray();
        var clip = new LyricDisplayClip
        {
            Id = "preview-clip", ContainerId = program.DefaultContainerId, LineIds = ids,
            ScheduleContext = new() { LineIds = ids, IsDefaultSegment = true },
        };
        return project with { LyricPresentation = tree with { Programs = [program with { Clips = [clip] }] } };
    }
}
