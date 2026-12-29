using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Backend.Hosting;

internal static class GraphOutputFailureMessage
{
    // 只从公开的实际诊断取出错误。Worker 内部异常和本机路径不能经状态消息直出。
    internal static string? From(string? code, RuntimeDiagnosticSnapshot? snapshot)
    {
        if (code != "GraphOutputBudgetExceeded" || snapshot is not { HasError: true }) return null;
        var entry = snapshot.ReadAll().LastOrDefault().Diagnostic;
        if (entry is null || entry.Diagnostic.Code != code || entry.Diagnostic.Severity != DiagnosticSeverity.Error)
            return null;
        string owner = entry.PackageIdentity is { } package
            ? $"{package.PackageId}/{package.ExportId} · {entry.InstanceId.Value}" : entry.InstanceId.Value;
        return FormattableString.Invariant($"{entry.TimeUs / 1_000_000m:0.######} s · {entry.Stage} · {entry.Diagnostic.Message} · {owner}");
    }
}
