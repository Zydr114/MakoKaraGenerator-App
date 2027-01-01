using System.Reflection;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Commands;
using MakoKaraGenerator.MkfxCli.Runtime;

using var cts = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    cts.Cancel();
};

try
{
    string[] effectiveArgs = ExtractGlobalOptions(args);

    if (effectiveArgs.Length == 0 || effectiveArgs[0] is "-h" or "--help" or "help")
    {
        PrintRootHelp();
        return ExitCodes.Success;
    }

    if (effectiveArgs[0] is "-v" or "--version" or "version")
    {
        string cliVer = Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "0.3.0";
        Console.WriteLine($"mkfx {cliVer} (MakoKaraGenerator Engine {ProductVersion.Current}, SDK {EffectPackageProfiles.V2.SdkVersion})");
        return ExitCodes.Success;
    }

    string command = effectiveArgs[0].ToLowerInvariant();
    string[] subArgs = effectiveArgs[1..];

    return command switch
    {
        "doctor" => await DoctorCommand.RunAsync(subArgs, cts.Token).ConfigureAwait(false),
        "api" => ApiCommand.Run(subArgs),
        "init" => InitCommand.Run(subArgs),
        "refresh" => RefreshCommand.Run(subArgs),
        "check" => await CheckCommand.RunAsync(subArgs, cts.Token).ConfigureAwait(false),
        "pack" => await PackCommand.RunAsync(subArgs, cts.Token).ConfigureAwait(false),
        "inspect" => await InspectCommand.RunAsync(subArgs, cts.Token).ConfigureAwait(false),
        "verify" => await VerifyCommand.RunAsync(subArgs, cts.Token).ConfigureAwait(false),
        "preview" => await PreviewCommand.RunAsync(subArgs, cts.Token).ConfigureAwait(false),
        _ => throw new CliUsageException($"未知子命令：{effectiveArgs[0]}。运行 mkfx --help 查看可用命令。"),
    };
}
catch (OperationCanceledException)
{
    Console.Error.WriteLine("操作已取消。");
    return ExitCodes.Cancelled;
}
catch (CliUsageException ex)
{
    Console.Error.WriteLine("参数错误：" + ex.Message);
    return ExitCodes.UsageError;
}
catch (CliEnvironmentException ex)
{
    Console.Error.WriteLine("环境错误：" + ex.Message);
    return ExitCodes.EnvironmentError;
}
catch (Exception ex)
{
    Console.Error.WriteLine($"执行失败 ({ex.GetType().Name})：{ex.Message}");
    return ExitCodes.ValidationFailed;
}

static string[] ExtractGlobalOptions(string[] rawArgs)
{
    List<string> remaining = new(rawArgs.Length);
    bool restPositional = false;

    for (int i = 0; i < rawArgs.Length; i++)
    {
        string arg = rawArgs[i];
        if (restPositional)
        {
            remaining.Add(arg);
            continue;
        }

        if (arg == "--")
        {
            restPositional = true;
            remaining.Add(arg);
            continue;
        }

        if (arg == "--cache-dir")
        {
            if (i + 1 >= rawArgs.Length || string.IsNullOrWhiteSpace(rawArgs[i + 1]))
                throw new CliUsageException("参数 --cache-dir 缺少目录路径。");
            EmbeddedResources.SetCacheRootOverride(rawArgs[++i]);
            continue;
        }

        if (arg.StartsWith("--cache-dir=", StringComparison.Ordinal))
        {
            string value = arg["--cache-dir=".Length..];
            if (string.IsNullOrWhiteSpace(value))
                throw new CliUsageException("参数 --cache-dir 缺少目录路径。");
            EmbeddedResources.SetCacheRootOverride(value);
            continue;
        }

        remaining.Add(arg);
    }

    return [.. remaining];
}

static void PrintRootHelp()
{
    Console.WriteLine($"""
        mkfx — MakoKaraGenerator SDK v2 (.mkfx) 独立无头开发、验收、预览与打包工具链
        引擎版本：{ProductVersion.Current} | 合同：packageVersion={EffectPackageProfiles.V2.PackageVersion} / sdkVersion={EffectPackageProfiles.V2.SdkVersion}
        兼容 SDK {string.Join("、", EffectPackageProfiles.SupportedV2Profiles.Select(p => Version.Parse(p.SdkVersion).ToString(2) + ".x"))}

        用法：
          mkfx <command> [options]

        子命令：
          doctor     检查本机 Vulkan/CPU 后端、脚本 SDK 参考集、内嵌字体与 FFmpeg
          api        离线查询 SDK 类型、成员、重载及对应清单声明（如 mkfx api RequestReplacement --json）
          init       生成合规 SDK v2 效果包骨架（controller / visual / graph / material / hybrid）
          refresh    刷新 manifest.json 中的 files[].sha256 并规范化格式
          check      静态闭包/合同校验（加 --compile 执行 Roslyn 纯度与资源准入编译）
          verify     真机 Vulkan/CPU 渲染验证、像素变化断言、关键帧拼图与 --workshop 工坊准入
          preview    渲染连续动画预览视频（webm/mp4）与静态封面（cover.webp）
          pack       准入校验并确定性导出 .mkfx 归档（含往返重读校验）
          inspect    查看包目录或 .mkfx 归档的结构化元数据（--json 可供市场索引复用）

        全局选项：
          --cache-dir <目录>  覆盖 SDK 参考集与编译缓存目录（亦可通过环境变量 MKFX_CACHE_DIR 指定）
          --json              将结果以 JSON 格式输出到 stdout（进度走 stderr）
          -q,--quiet          静默常规日志
          -h,--help           查看帮助（可配合子命令，如 mkfx verify --help）
          --version           查看版本信息
        """);
}
