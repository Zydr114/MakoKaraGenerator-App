using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

/// <summary>当前采样一次覆盖的写入者。保留类型化的实际值（包括显式关闭）及包修订。</summary>
public sealed record EffectConflictWriter(EffectInstanceId InstanceId, string ArtifactHash,
    EffectPackageIdentity? PackageIdentity, TextWrite Write, double Weight);

/// <summary>后端逐帧冲突记录。Target 表示写入作用域，DrawUnits 是该装载中实际受影响的整形单元。</summary>
public sealed record EffectConflictDiagnostic(string Code, string Stage, long TimeUs, BindingId BindingId,
    ImmutableArray<DrawUnitId> DrawUnits, TextTarget Target, TextState? State, string Property,
    EffectConflictWriter Previous, EffectConflictWriter Effective);
