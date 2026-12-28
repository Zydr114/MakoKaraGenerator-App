using System.Runtime.CompilerServices;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    // 同一个层级场景可用于多个采样。不能改写按 SceneFrame 缓存的二维顺序。
    private static readonly ConditionalWeakTable<PreparedRenderFrame, CaptureSceneIndex> ProjectedIndices = new();

    private static CaptureSceneIndex SceneIndex(SceneFrame scene, PreparedRenderFrame? prepared) =>
        prepared is { Projections.IsEmpty: false }
            ? ProjectedIndices.GetValue(prepared, static frame => new(frame.HierarchyScene, frame))
            : CaptureIndices.GetValue(scene, static frame => new(frame));

    private static SceneDrawItem[] OrderScenePlanes(SceneDrawItem[] items, PreparedRenderFrame? prepared)
    {
        if (prepared is null || items.Length < 2) return items;
        var lines = prepared.FinalLineGeometry.ToDictionary(line => line.Target.BindingId, line => line.BaseGeometry.Depth);
        // 只有有装载身份的文字参与相机域排序，字幕保留场景槽位。
        var slots = Enumerable.Range(0, items.Length).Where(index => items[index].Block is null).ToArray();
        var keys = slots.Select(index =>
        {
            var item = items[index];
            var id = new BindingId(item.Line?.BindingId ?? item.Mark!.Geometry.BindingId!);
            return (prepared.CameraDomains.GetValueOrDefault(id), lines.GetValueOrDefault(id));
        }).ToArray();
        var sorted = StablePlaneOrder(keys);
        var result = (SceneDrawItem[])items.Clone();
        for (int i = 0; i < slots.Length; i++) result[slots[i]] = items[slots[sorted[i]]];
        return result;
    }

    // 每个相机域只回填自己在原计划中占据的位置。相等深度由稳定排序保留原顺序。
    internal static int[] StablePlaneOrder((GroupTarget? Domain, double Depth)[] keys)
    {
        var result = new int[keys.Length];
        foreach (var domain in Enumerable.Range(0, keys.Length).GroupBy(index => keys[index].Domain))
        {
            var order = domain.OrderBy(index => keys[index].Depth).ToArray();
            int i = 0;
            foreach (int slot in domain) result[slot] = order[i++];
        }
        return result;
    }

    // 材质成员按代表深度绘入各颜色部件。图执行依赖和同目标实例顺序不受排序影响。
    private static IEnumerable<ImageEffectTarget> OrderProjectedMembers(PreparedRenderFrame frame, ObjectRenderPlan plan)
    {
        var id = plan.Item.Line!.BindingId;
        var depth = frame.FinalGeometry.Where(t => t.WithRuby.BindingId.Value == id)
            .ToDictionary(t => t.WithRuby, t => t.BaseGeometry.Depth);
        double fallback = frame.FinalLineGeometry.First(l => l.Target.BindingId.Value == id).BaseGeometry.Depth;
        double remaining = depth.Where(pair => !plan.ExcludedTokens.Contains(pair.Key.TokenId.Value))
            .Select(pair => pair.Value).DefaultIfEmpty(fallback).Average();
        return plan.TokenTargets.Cast<ImageEffectTarget>().Prepend(plan.Target)
            .OrderBy(member => member is ImageEffectTarget.Token token ? depth.GetValueOrDefault(token.Target, fallback) : remaining);
    }
}
