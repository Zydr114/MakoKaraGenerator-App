using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Scripting.Projection;

/// <summary>为 SDK 建立只读展示来源。字幕借用源目录的分支、行和元素身份，工程歌词与演唱事件保持独立。</summary>
internal static class TextPresentationProjection
{
    internal static IEnumerable<TextLinePresentation> Blocks(ProjectSnapshot snapshot)
        => TextPresentationCatalog.For(snapshot).Rows.DistinctBy(static row => row.Block.NodeId, StringComparer.Ordinal);

    internal static IEnumerable<LyricBranch> Branches(ProjectSnapshot snapshot)
        => snapshot.Lyrics.Branches.Concat(Blocks(snapshot).Select(static row => row.Branch));

    internal static IEnumerable<SourceProgram> Programs(ProjectSnapshot snapshot)
    {
        var tree = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics);
        foreach (var program in tree.Programs)
            yield return new(new(program.Id), new(program.BranchId), new(program.RootContainerId), new(program.DefaultContainerId));

        // 工程旧程序允许任意合法用户 ID，不能仅凭前缀推断来源。
        if (TextPresentationCatalog.For(snapshot).Rows.IsEmpty) yield break;
        var ids = tree.Programs.Select(static program => program.Id).ToHashSet(StringComparer.Ordinal);
        foreach (var row in Blocks(snapshot))
        {
            string id = row.Branch.Id;
            while (!ids.Add(id)) id += "#";
            var node = new NodeId(row.Block.NodeId);
            yield return new(new(id), new(row.Branch.Id), node, node);
        }
    }
}
