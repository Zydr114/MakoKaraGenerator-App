using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Backend.Worker;

// 作者可以自行构造同码 EffectOutputException。只有引擎生成的预算详情才可跨越 Worker 边界。
internal static class GraphOutputFailure
{
    internal const string Code = "GraphOutputBudgetExceeded";

    internal static string? Detail(Exception failure) => failure switch
    {
        EffectFailureException { Code: Code, InnerException: { } cause } => Detail(cause),
        EffectOutputException { Code: Code, IsEngineBudgetFailure: true } output => output.Message,
        PreparedFrameException { Code: Code } prepared => prepared.Message,
        _ => null,
    };

    // 在完整发生记录后追加本次宿主拒绝，保留脚本先前的警告、序号及身份。
    internal static RuntimeDiagnosticSnapshot? Snapshot(EffectFailureException failure)
    {
        var actual = failure.DiagnosticSnapshot;
        if (Detail(failure) is not { } message) return actual;
        return (actual ?? RuntimeDiagnosticSnapshot.Empty).Append([
            new(failure.InstanceId, failure.ArtifactHash, failure.Stage, failure.TimeUs,
                new(DiagnosticSeverity.Error, failure.Code, message)) { PackageIdentity = failure.PackageIdentity }
        ]);
    }
}
