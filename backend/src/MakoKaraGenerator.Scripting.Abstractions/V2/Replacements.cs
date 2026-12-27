using System.Collections.Immutable;
using System.Runtime.ExceptionServices;

namespace MakoKaraGenerator.Scripting.V2;

public sealed partial class TextOutput
{
    private HashSet<TextTarget>? _replacementRequests;

    /// <summary>申请接管整行、字族、底字或独立字簇。在 EvaluateVisuals 中按仲裁结果提交。</summary>
    public void RequestReplacement(TextTarget target)
    {
        RequireOpen();
        try
        {
            Require(target, CapabilityNames.VisualsReplacement);
            Require(target, CapabilityNames.VisualsTextSurface);
            if (target is not (TextTarget.Line or TextTarget.Family or TextTarget.Base or TextTarget.Cluster))
                throw new EffectOutputException("InvalidReplacementTarget", "本体替换仅支持可捕获的文字目标。");
            RequireIndependentStyle(target);
            _replacementRequests ??= [];
            if (_replacementRequests.Count >= ReplacementGeometry.MaximumRequests)
                throw new EffectOutputException("ReplacementBudgetExceeded", "本帧替换申请过多。");
            if (!_replacementRequests.Add(target))
                throw new EffectOutputException("DuplicateReplacement", "已经申请接管此目标。");
            _writes.Add(new TextWrite.Replacement(target));
        }
        catch (Exception error) { _transientStyleFailure ??= ExceptionDispatchInfo.Capture(error); throw; }
    }
}

public abstract partial record TextWrite
{
    /// <summary>一次有效的本体接管申请，是否获权由宿主逐真实单元仲裁。</summary>
    public sealed record Replacement : TextWrite
    {
        internal Replacement(TextTarget target) : base(target) { }
    }
}

internal sealed record ReplacementGrants(ImmutableArray<TextTarget> Targets,
    ImmutableDictionary<TextTarget, ReplacementSelection> Allowed, int UnitCount)
{
    internal static ReplacementGrants Empty { get; } = new([], ImmutableDictionary<TextTarget, ReplacementSelection>.Empty, 0);
}

/// <summary>当前晚期调用内的只读接管结果。</summary>
public readonly ref struct Replacements
{
    private readonly ParticleFrame _stage;
    private readonly ReplacementGrants _grants;
    internal Replacements(ParticleFrame stage, ReplacementGrants grants) { _stage = stage; _grants = grants; }

    /// <summary>仅当目标及其全部真实绘制单元属于本实例时返回真。部分获权时可查询其获权子目标。</summary>
    public bool IsGranted(TextTarget target)
    {
        _stage.RequireOpen();
        ArgumentNullException.ThrowIfNull(target);
        return _grants.Allowed.ContainsKey(target);
    }

    /// <summary>当前实例必须提交的互不重叠的目标集合。可逐项提交，或完整细分为获权子目标。</summary>
    public ImmutableArray<TextTarget> GrantedTargets
    {
        get { _stage.RequireOpen(); return _grants.Targets; }
    }
}

public readonly partial struct VisualFrame
{

    /// <summary>取得当前装载、当前实例的逐单元仲裁结果。</summary>
    public Replacements Replacements => Source.HasCapability(CapabilityNames.VisualsReplacement)
        && Source.HasCapability(CapabilityNames.VisualsTextSurface) ? new(Particles, Grants ?? ReplacementGrants.Empty)
        : throw new EffectOutputException("UndeclaredCapability", "本体替换需要 visuals.replacement 和 visuals.textSurface。");
}

internal sealed record ReplacementDraw(ReplacementSelection Selection, Mesh2D Mesh, TextSurfaceSource Source);

public sealed partial class VisualOutput
{
    internal ReplacementGrants? Grants { get; set; }
    private HashSet<(BindingId, DrawUnitId)>? _claimed;
    private List<ReplacementDraw>? _replacements;
    internal IReadOnlyList<ReplacementDraw> ReplacementDraws => _replacements ?? (IReadOnlyList<ReplacementDraw>)Array.Empty<ReplacementDraw>();

    /// <summary>用网格接管当前获权目标的所选上游部件。UV 以同目标文字表面 Bounds 归一化。</summary>
    public void ReplaceWithMesh(TextTarget target, Mesh2D mesh, TextSurface surface)
    {
        RequireOpen();
        try
        {
            ArgumentNullException.ThrowIfNull(target);
            ArgumentNullException.ThrowIfNull(mesh);
            if (!_capabilities.Contains(CapabilityNames.VisualsReplacement) || !_capabilities.Contains(CapabilityNames.VisualsTextSurface))
                throw new EffectOutputException("UndeclaredCapability", "本体替换需要 visuals.replacement 和 visuals.textSurface。");
            if (Grants is null || !Grants.Allowed.TryGetValue(target, out var selected))
                throw new EffectOutputException("ReplacementNotGranted", "未获权或仅部分获权，不能提交此目标。");
            var source = surface.Resolve(_owner, Scope);
            if (source.Target != target || mesh.Vertices.IsEmpty)
                throw new EffectOutputException("InvalidReplacement", "接管需要同一目标的上游文字和非空网格。");
            _claimed ??= [];
            foreach (var unit in selected.DrawUnits)
                if (!_claimed.Add((selected.BindingId, unit)))
                    throw new EffectOutputException("DuplicateReplacement", "同一真实单元不能重复接管。");
            long requested = checked(_count + mesh.Vertices.Length);
            if (requested > _budget.DrawItemLimit)
                throw new EffectOutputException("VisualOutputBudgetExceeded", "本体替换与晚期图元超过绘制项预算。");
            long bytes = ReplacementGeometry.Cost(mesh, selected.DrawUnits.Length);
            if (bytes > ParticleLimits.MaximumFrameBytes - _bytes) throw MemoryExceeded();
            _reserveBytes?.Invoke(bytes);
            _count = requested; _bytes += bytes;
            (_replacements ??= []).Add(new(selected, mesh, source));
        }
        catch (Exception error) { _budgetFailure = ExceptionDispatchInfo.Capture(error); throw; }
    }

    private void RequireReplacements()
    {
        if ((Grants?.UnitCount ?? 0) != (_claimed?.Count ?? 0))
            throw new EffectOutputException("MissingReplacement", "获权后未完整提交全部绘制单元。");
    }
}
