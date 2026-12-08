using System.Runtime.CompilerServices;

namespace MakoKaraGenerator.TestSupport;

/// <summary>
/// 测试程序集加载时补齐 Windows 工具 PATH。逻辑在 <see cref="TestMediaToolPaths"/>，
/// 这里只保证初始化发生在测试入口之前，与原先把该文件硬编进测试程序集时一致。
/// </summary>
internal static class TestSupportStartup
{
    [ModuleInitializer]
    internal static void Initialize() => TestMediaToolPaths.Initialize();
}
