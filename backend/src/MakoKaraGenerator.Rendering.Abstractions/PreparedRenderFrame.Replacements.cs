using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

/// <summary>只接管同一装载中列出的真实单元和部件。Bounds 为本次文字表面的逻辑 UV 参考框。</summary>
public sealed record PreparedTextReplacement(EffectInstanceId InstanceId, string ArtifactHash,
    EffectPackageIdentity? PackageIdentity, TextTarget Target, BindingId BindingId,
    ImmutableArray<DrawUnitId> DrawUnits, ImmutableArray<TextClusterTarget> Clusters,
    TextSurfaceParts Parts, Rect2 Bounds, Mesh2D Mesh);

public sealed partial class PreparedRenderFrame
{
    /// <summary>晚期提交且校验成功的本体替换。原始文字捕获不读取此集合。</summary>
    public ImmutableArray<PreparedTextReplacement> Replacements { get; private init; } = [];

    /// <summary>一次提交全部替换，拒绝越界、重复接管、伪造装载和超预算网格。</summary>
    public PreparedRenderFrame WithReplacements(ImmutableArray<PreparedTextReplacement> values)
    {
        if (values.IsDefault || !Replacements.IsEmpty)
            throw new PreparedFrameException("InvalidReplacement", "替换须一次提交完整的当前帧结果。");
        if (values.IsEmpty) return this;
        var geometry = new ReplacementGeometry(FinalLineGeometry, FinalGeometry);
        HashSet<(BindingId, DrawUnitId)> claimed = [];
        long count = OverlayBatches.Sum(item => item.ItemCount);
        long bytes = OverlayBatches.Sum(OverlayMemoryCost.Estimate);
        foreach (var item in values)
        {
            if (item is null || !item.InstanceId.IsValid || string.IsNullOrWhiteSpace(item.ArtifactHash)
                || item.Target is null || !Enum.IsDefined(item.Parts) || item.Mesh is null || item.Mesh.Vertices.IsEmpty
                || item.DrawUnits.IsDefaultOrEmpty || item.Clusters.IsDefault)
                throw new PreparedFrameException("InvalidReplacement", "本体替换需要真实目标、作者来源和有效网格。");
            ReplacementSelection source;
            try { source = geometry.Get(item.Target); }
            catch (EffectOutputException error) { throw new PreparedFrameException(error.Code, error.Message) { TextTarget = item.Target }; }
            if (source.BindingId != item.BindingId || !source.DrawUnits.SequenceEqual(item.DrawUnits)
                || !source.Clusters.SequenceEqual(item.Clusters))
                throw new PreparedFrameException("InvalidReplacementTarget", "本体替换与原装载单元不一致。") { TextTarget = item.Target };
            foreach (var unit in item.DrawUnits)
                if (!claimed.Add((item.BindingId, unit)))
                    throw new PreparedFrameException("DuplicateReplacement", "同一真实单元不能重复接管。") { TextTarget = item.Target };
            count += item.Mesh.Vertices.Length;
            bytes += ReplacementGeometry.Cost(item.Mesh, item.DrawUnits.Length);
            if (claimed.Count > ReplacementGeometry.MaximumUnits || count > VisualBudget.DrawItemLimit)
                throw new PreparedFrameException("VisualOutputBudgetExceeded", "本体替换超过绘制项预算。") { TextTarget = item.Target };
            if (bytes > ParticleLimits.MaximumFrameBytes)
                throw new PreparedFrameException("VisualOutputMemoryExceeded", "本体替换超过帧字节预算。") { TextTarget = item.Target };
        }
        return new(this, OverlayBatches, DiagnosticSnapshot, VisualBudget) { Replacements = values };
    }
}
