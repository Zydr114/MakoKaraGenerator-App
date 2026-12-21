using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

public sealed partial class PreparedRenderFrame
{
    /// <summary>全部图元依稳定实例／批次顺序固定，共用名字和预算。</summary>
    public ImmutableArray<OverlayBatch> OverlayBatches { get; } = [];
    /// <summary>图元作者的固定编译与包身份，供后端错误保留真实来源。</summary>
    public ImmutableArray<PreparedOverlayOwner> OverlayOwners { get; private init; } = [];
    /// <summary>完整输出中的圆点视图，不丢弃其他图元。</summary>
    public ImmutableArray<DotBatch> DotBatches { get; } = [];
    /// <summary>按实例和写入顺序固定的临时辉光输出。</summary>
    public ImmutableArray<PreparedTransientGlow> TransientGlows { get; private init; } = [];
    /// <summary>按实例和写入顺序固定的临时阴影输出。</summary>
    public ImmutableArray<PreparedTransientShadow> TransientShadows { get; private init; } = [];
    /// <summary>本帧固定的全实例绘制预算，不因预览密度自动减少。</summary>
    public VisualOutputBudget VisualBudget { get; } = VisualOutputBudget.Default;
    /// <summary>附加已完成的视觉输出和诊断，保留文字／几何闭包的全部引用。</summary>
    public PreparedRenderFrame WithVisualOutput(ImmutableArray<DotBatch> batches, ImmutableArray<RuntimeDiagnostic> diagnostics,
        VisualOutputBudget? budget = null)
        => WithOverlayOutput(batches.IsDefault ? default : [.. batches.Cast<OverlayBatch>()], diagnostics, budget);
    /// <summary>附加封闭图元协议，保留完整文字、几何及资源闭包。</summary>
    public PreparedRenderFrame WithOverlayOutput(ImmutableArray<OverlayBatch> batches, ImmutableArray<RuntimeDiagnostic> diagnostics,
        VisualOutputBudget? budget = null, ImmutableArray<PreparedOverlayOwner> owners = default)
        => WithOverlaySnapshot(batches, OverlayDiagnostics(diagnostics), budget, owners);
    private RuntimeDiagnosticSnapshot OverlayDiagnostics(ImmutableArray<RuntimeDiagnostic> diagnostics)
    {
        if (diagnostics.IsDefault || diagnostics.Any(static item => item is null || item.Diagnostic is null
            || item.Diagnostic.Severity == DiagnosticSeverity.Error))
            throw new PreparedFrameException("InvalidPreparedDiagnostics", "成功视觉帧不能包含无效或 Error 诊断。");
        return diagnostics.SequenceEqual(Diagnostics) ? DiagnosticSnapshot : RuntimeDiagnosticSnapshot.FromArray(diagnostics);
    }
    /// <summary>宿主附加圆点输出与稳定发生快照，不读取完整兼容诊断数组。</summary>
    public PreparedRenderFrame WithVisualSnapshot(ImmutableArray<DotBatch> batches, RuntimeDiagnosticSnapshot diagnostics,
        VisualOutputBudget? budget = null)
        => WithOverlaySnapshot(batches.IsDefault ? default : [.. batches.Cast<OverlayBatch>()], diagnostics, budget);

    /// <summary>附加经过目标、数值和实例身份验证的临时装饰输出。</summary>
    public PreparedRenderFrame WithTransientStyles(ImmutableArray<PreparedTransientGlow> glows,
        ImmutableArray<PreparedTransientShadow> shadows)
    {
        if (glows.IsDefault || shadows.IsDefault || glows.Length + shadows.Length > GraphBindingBudget.MaximumWrites)
            throw new PreparedFrameException("GraphOutputBudgetExceeded", "临时装饰写入超过固定帧图／材质事务预算。");
        foreach (var item in glows)
        {
            if (item is null || !item.InstanceId.IsValid || string.IsNullOrWhiteSpace(item.ArtifactHash) || item.Write is null
                || item.Write.Target is not (TextTarget.Family or TextTarget.Base or TextTarget.Mark)
                || !Enum.IsDefined(item.Write.State) || !double.IsFinite(item.Write.Weight) || item.Write.Weight is < 0 or > 1)
                throw new PreparedFrameException("InvalidPreparedTransientStyle", "临时辉光写入或作者身份无效。");
            ValidateTarget(item.Write.Target);
        }
        foreach (var item in shadows)
        {
            if (item is null || !item.InstanceId.IsValid || string.IsNullOrWhiteSpace(item.ArtifactHash) || item.Write is null
                || item.Write.Target is not (TextTarget.Family or TextTarget.Base or TextTarget.Mark)
                || !Enum.IsDefined(item.Write.State) || !double.IsFinite(item.Write.Weight) || item.Write.Weight is < 0 or > 1)
                throw new PreparedFrameException("InvalidPreparedTransientStyle", "临时阴影写入或作者身份无效。");
            ValidateTarget(item.Write.Target);
        }
        if (glows.SequenceEqual(TransientGlows) && shadows.SequenceEqual(TransientShadows)) return this;
        return new(this, OverlayBatches, DiagnosticSnapshot, VisualBudget)
        { TransientGlows = glows, TransientShadows = shadows };

        void ValidateTarget(TextTarget target)
        {
            bool exists = target switch
            {
                TextTarget.Family family => HierarchyScene.TokenGeometries.Any(item => item.WithRuby == family.Value),
                TextTarget.Base basic => HierarchyScene.TokenGeometries.Any(item => item.BaseOnly == basic.Value),
                TextTarget.Mark mark => HierarchyScene.MarkGeometries.Any(item => item.Target == mark.Value),
                _ => false,
            };
            if (!exists) throw new PreparedFrameException("InvalidPreparedTransientStyleTarget", "临时装饰目标不属于本帧。");
        }
    }
    /// <summary>读取一个真实文字目标的辉光贡献，保持实例和写入顺序。</summary>
    public ImmutableArray<PreparedTransientGlow> GetTransientGlows(TextTarget target)
    {
        ArgumentNullException.ThrowIfNull(target);
        return [.. TransientGlows.Where(item => item.Write.Target == target)];
    }
    /// <summary>读取一个真实文字目标的阴影贡献，保持实例和写入顺序。</summary>
    public ImmutableArray<PreparedTransientShadow> GetTransientShadows(TextTarget target)
    {
        ArgumentNullException.ThrowIfNull(target);
        return [.. TransientShadows.Where(item => item.Write.Target == target)];
    }
    /// <summary>宿主附加封闭图元及完整稳定诊断日志。</summary>
    public PreparedRenderFrame WithOverlaySnapshot(ImmutableArray<OverlayBatch> batches, RuntimeDiagnosticSnapshot diagnostics,
        VisualOutputBudget? budget = null, ImmutableArray<PreparedOverlayOwner> owners = default)
    {
        ArgumentNullException.ThrowIfNull(diagnostics);
        budget ??= VisualOutputBudget.Default;
        if (owners.IsDefault) owners = OverlayOwners;
        if (owners.Any(owner => owner is null || !owner.InstanceId.IsValid || string.IsNullOrWhiteSpace(owner.ArtifactHash))
            || owners.Select(owner => owner.InstanceId).Distinct().Count() != owners.Length)
            throw new PreparedFrameException("InvalidPreparedOverlayOwner", "图元作者来源须有唯一真实实例与编译身份。");
        if (batches.IsDefault) throw new PreparedFrameException("InvalidPreparedOverlay", "图元批次不能是 default。");
        if (diagnostics.HasError)
            throw new PreparedFrameException("InvalidPreparedDiagnostics", "成功视觉帧不能包含无效或 Error 诊断。");
        HashSet<(EffectInstanceId, OutputId)> identities = [];
        long count = 0, bytes = 0;
        foreach (var batch in batches)
        {
            if (batch is null || !batch.InstanceId.IsValid || !batch.Id.IsValid || !Enum.IsDefined(batch.Layer)
                || !batch.IsValid || !identities.Add((batch.InstanceId, batch.Id)))
                throw new PreparedFrameException("InvalidPreparedOverlay", "图元批次身份／层级／数组或数值无效。");
            count = checked(count + batch.ItemCount);
            if (count > budget.DrawItemLimit)
                throw new PreparedFrameException("VisualOutputBudgetExceeded", $"全部实例绘制项请求 {count}，限制 {budget.DrawItemLimit}。");
            long additional;
            try { additional = OverlayMemoryCost.Estimate(batch); }
            catch (OverflowException) { throw MemoryExceeded(batch); }
            if (additional > Scripting.V2.ParticleLimits.MaximumFrameBytes - bytes) throw MemoryExceeded(batch);
            bytes += additional;
        }
        if (owners.SequenceEqual(OverlayOwners) && batches.SequenceEqual(OverlayBatches) && ReferenceEquals(diagnostics, DiagnosticSnapshot) && budget == VisualBudget) return this;
        return new(this, batches, diagnostics, budget) { OverlayOwners = owners };

        Exception MemoryExceeded(OverlayBatch batch)
        {
            var error = new PreparedFrameException("VisualOutputMemoryExceeded", "全部实例图元快照超过固定帧字节预算。");
            var owner = owners.SingleOrDefault(item => item.InstanceId == batch.InstanceId);
            return owner is null ? error : owner.Failure(TimeUs, error.Code, error);
        }
    }
    private PreparedRenderFrame(PreparedRenderFrame source, ImmutableArray<OverlayBatch> batches,
        RuntimeDiagnosticSnapshot diagnostics, VisualOutputBudget budget)
    {
        Snapshot = source.Snapshot; RuntimeInputsFingerprint = source.RuntimeInputsFingerprint; TimeUs = source.TimeUs; OutputMode = source.OutputMode; Target = source.Target;
        Scene = source.Scene; HierarchyScene = source.HierarchyScene; LineTransforms = source.LineTransforms;
        GroupTransforms = source.GroupTransforms;
        GroupOpacities = source.GroupOpacities;
        TokenTransforms = source.TokenTransforms; TokenStyles = source.TokenStyles; _styles = source._styles; LoadedSourceStyles = source.LoadedSourceStyles;
        BaseTransforms = source.BaseTransforms; BaseStyles = source.BaseStyles; ClusterTransforms = source.ClusterTransforms;
        BaseDrawingStyles = source.BaseDrawingStyles; BaseAppearances = source.BaseAppearances; BaseMaterials = source.BaseMaterials;
        TextWarps = source.TextWarps; ConflictDiagnostics = source.ConflictDiagnostics;
        MarkTransforms = source.MarkTransforms; MarkStyles = source.MarkStyles; _markStyles = source._markStyles;
        FinalLineGeometry = source.FinalLineGeometry; FinalGeometry = source.FinalGeometry;
        FinalMarkGeometry = source.FinalMarkGeometry; FinalGroupGeometry = source.FinalGroupGeometry; Playback = source.Playback;
        DiagnosticSnapshot = diagnostics; OverlayOwners = source.OverlayOwners; OverlayBatches = batches; DotBatches = [.. batches.OfType<DotBatch>()]; VisualBudget = budget;
        TransientGlows = source.TransientGlows; TransientShadows = source.TransientShadows;
        ImageEffects = source.ImageEffects; Materials = source.Materials; SourceMaterials = source.SourceMaterials;
        V2ParticleSnapshots = source.V2ParticleSnapshots; V2Particles = source.V2Particles; V2AnchorStatistics = source.V2AnchorStatistics;
        _appearances = source._appearances; _markAppearances = source._markAppearances;
    }
}
