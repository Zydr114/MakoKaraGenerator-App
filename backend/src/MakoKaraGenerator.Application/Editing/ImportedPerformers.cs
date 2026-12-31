using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Lyrics.Import;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Application.Editing;

/// <summary>在目标工程快照上绑定来源演唱者，歌词和名册由调用方一次提交。</summary>
public static class ImportedPerformers
{
    // 预检会把同一角色组投影到多行或多个字词上。先按编辑器的名册限制验证，避免放大超长标签。
    internal static void ValidateSource(LyricsImportResult prepared)
    {
        if (prepared.Report.ImporterId != KrlImporter.IdValue) return;
        HashSet<string> names = new(StringComparer.Ordinal);
        ImmutableArray<string>? previous = null;
        void Check(ImmutableArray<string>? group)
        {
            if (group is not { } roles || group == previous) return;
            previous = roles;
            foreach (string name in roles)
            {
                if (name.Length > PerformerEditUseCase.MaxNameLength)
                    throw new ArgumentException($"KRL 角色名不能超过 {PerformerEditUseCase.MaxNameLength} 个字符。");
                if (names.Add(name) && names.Count > PerformerEditUseCase.MaxPerformers)
                    throw new ArgumentException($"KRL 演唱者不能超过 {PerformerEditUseCase.MaxPerformers} 位。");
            }
        }
        foreach (var line in prepared.Document.Lines)
        {
            Check(line.PerformerIds);
            foreach (var token in line.Tokens) Check(token.PerformerIds);
        }
    }

    /// <summary>KRL 按角色名匹配。其他格式（包括使用工程 ID 的 TTML）维持原有身份语义。</summary>
    public static (LyricsDocument Document, ImmutableArray<PerformerDefinition> Performers) Bind(
        Project target, LyricsImportResult prepared, LyricsImportPreparationGuard? guard = null)
    {
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(prepared);
        if (prepared.Report.ImporterId != KrlImporter.IdValue) return (prepared.Document, target.Performers);

        // 只按导入前名册判定唯一性。同一文件内重复使用的重名角色只新增一次。
        var existing = target.Performers.ToLookup(person => person.Name, StringComparer.Ordinal);
        Dictionary<string, string> resolved = new(StringComparer.Ordinal);
        Project candidate = target;
        string Resolve(string name)
        {
            if (resolved.TryGetValue(name, out string? id)) return id;
            guard?.Item(name);
            var matches = existing[name];
            if (matches.Count() == 1) id = matches.Single().Id;
            else
            {
                candidate = PerformerEditUseCase.Add(candidate, name, NextColor(candidate.Performers), null);
                id = candidate.Performers[^1].Id;
            }
            resolved.Add(name, id);
            return id;
        }

        ImmutableArray<string>? Map(ImmutableArray<string>? names)
        {
            if (names is not { } values) return null;
            guard?.Reserve(64L + 16L * values.Length);
            return [.. values.Select(Resolve)];
        }

        LyricLine BindLine(LyricLine line)
        {
            if (line.PerformerIds.HasValue) return line with { PerformerIds = Map(line.PerformerIds) };
            if (!line.Tokens.Any(t => t.PerformerIds.HasValue)) return line;
            guard?.Reserve(128L + 128L * line.Tokens.Length);
            return line with { Tokens = [.. line.Tokens.Select(t => t with { PerformerIds = Map(t.PerformerIds) })] };
        }

        // KRL 只生成一个主来源，整行同唱与行内换人分别标注在行和字词上。
        guard?.Reserve(128L + 128L * prepared.Document.Lines.Length);
        var document = prepared.Document with { Lines = [.. prepared.Document.Lines.Select(BindLine)] };
        return (document, candidate.Performers);
    }

    // 与编辑器 model/performers.ts 的新增演唱者默认色一致。永不读取 KRL 样式。
    private static readonly RgbaColor[] Palette = [
        new(255, 102, 170), new(76, 141, 255), new(61, 220, 151), new(255, 184, 77),
        new(179, 136, 255), new(255, 107, 107), new(38, 198, 218), new(174, 213, 129),
    ];

    private static RgbaColor NextColor(ImmutableArray<PerformerDefinition> performers)
    {
        var used = performers.Select(p => p.Color with { Alpha = 255 }).ToHashSet();
        foreach (var color in Palette)
            if (!used.Contains(color)) return color;
        for (int i = 0; ; i++)
        {
            double hue = i * 137.508 % 360 / 60;
            byte Channel(int n)
            {
                double k = (n + hue) % 6;
                return (byte)Math.Round(255 * (0.88 - 0.56 * Math.Clamp(Math.Min(k, 4 - k), 0, 1)), MidpointRounding.AwayFromZero);
            }
            RgbaColor color = new(Channel(5), Channel(3), Channel(1));
            if (!used.Contains(color)) return color;
        }
    }
}
