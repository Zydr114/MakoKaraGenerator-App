namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>
/// GPU 分支默认记为跳过。只有 <c>MAKO_GPU_SMOKE=1</c> 时才执行，避免未跑的用例被计为通过。
/// </summary>
internal static class GpuSmoke
{
    internal const string Reason = "GPU smoke tests require MAKO_GPU_SMOKE=1.";

    internal static bool Enabled =>
        string.Equals(Environment.GetEnvironmentVariable("MAKO_GPU_SMOKE"), "1", StringComparison.Ordinal);
}
