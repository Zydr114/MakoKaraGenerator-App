using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline : ITextClusterProvider
{
    ImmutableArray<(int Start, int End)> ITextClusterProvider.GetIndivisibleRanges(TextLinePresentation row)
        => ((ITextClusterProvider)_geometry).GetIndivisibleRanges(row);

    // 索引沿用合成行的整形单元顺序。每个字簇只归一个静态绘制区间，跨片段连字不会被切开。
    private static readonly ConditionalWeakTable<BlockRow, BlockRun?[]> CaptionOwners = new();

    private static BlockRun?[] IndexCaptionOwners(BlockRow row)
    {
        var owners = new BlockRun?[row.ShapeRuns.Sum(run => run.Shaped.DrawUnits.Length)];
        foreach (var run in row.Runs)
        {
            if (run.DrawUnitIndices.IsDefault)
                Array.Fill(owners, run, run.Run.DrawUnitStart, run.Shaped.DrawUnits.Length);
            else
                foreach (int local in run.DrawUnitIndices)
                    owners[run.Run.DrawUnitStart + local] = run;
        }
        return owners;
    }

    // 已求出的效果分区保留目标、映射、装饰和透明度。只有未独立写入的原文字从片段继承外观。
    // 纯空白的整形区间保留在几何里，不参与颜色与覆盖率绘制。
    private static List<TextRun> ApplyCaptionPaint(BlockRow row, List<TextRun> runs)
    {
        var owners = CaptionOwners.GetValue(row, IndexCaptionOwners);
        var result = new List<TextRun>(Math.Max(row.Runs.Length, runs.Count));
        foreach (var run in runs)
        {
            int count = run.Units.IsDefault ? owners.Length : run.Units.Length;
            int Unit(int i) => run.Units.IsDefault ? i : run.Units[i];
            for (int start = 0; start < count;)
            {
                var owner = owners[Unit(start)];
                int end = start + 1;
                while (end < count && ReferenceEquals(owners[Unit(end)], owner)) end++;
                if (owner is not null)
                {
                    var units = run.Units.IsDefault ? Enumerable.Range(start, end - start).ToImmutableArray()
                        : run.Units.Slice(start, end - start);
                    result.Add(run with
                    {
                        Style = run.Token.HasValue ? run.Style : StaticStyleProjection.DrawingSeed(owner.Style),
                        FontOptions = owner.Options,
                        Units = units,
                    });
                }
                start = end;
            }
        }
        return result;
    }
}
