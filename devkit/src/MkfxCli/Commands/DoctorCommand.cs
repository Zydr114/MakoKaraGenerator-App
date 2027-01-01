using System.Runtime.InteropServices;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.MkfxCli.Preview;
using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.MkfxCli.Commands;

internal static class DoctorCommand
{
    private static readonly HashSet<string> Flags = ["json", "quiet", "verbose", "help"];
    private static readonly HashSet<string> ValueOptions = ["ffmpeg"];

    internal static async Task<int> RunAsync(string[] args, CancellationToken cancellationToken)
    {
        var parsed = ParsedArgs.Parse(args, Flags, ValueOptions, new Dictionary<string, string> { ["h"] = "help", ["q"] = "quiet" });
        if (parsed.HasFlag("help"))
        {
            Console.WriteLine("""
                用法：mkfx doctor [--ffmpeg <路径>] [--json]

                检查本机运行环境：Vulkan/CPU 渲染后端读回、脚本 SDK 参考集、内嵌 Resource Han Rounded 700 字体及 FFmpeg 编码器。
                """);
            return ExitCodes.Success;
        }

        var output = new CliOutput(parsed.HasFlag("json"), parsed.HasFlag("quiet"), parsed.HasFlag("verbose"));

        var vulkan = ProbeBackend("vulkan", cancellationToken);
        var cpu = ProbeBackend("cpu", cancellationToken);

        ScriptIdentityInfo scriptInfo;
        try
        {
            string refsDir = EmbeddedResources.EnsureScriptRefsDirectory();
            var identity = ScriptCompilationIdentity.ForDeployment(refsDir);
            var refInfo = ScriptReferenceIdentity.Read(refsDir);
            scriptInfo = new(true, refsDir, identity.CompilerVersion, identity.EngineIdentity, identity.AnalysisRulesVersion,
                refInfo.Count, refInfo.SdkIdentity[..16], null);
        }
        catch (Exception ex)
        {
            scriptInfo = new(false, null, null, null, null, 0, null, ex.Message);
        }

        FontDoctorInfo fontInfo;
        try
        {
            using var japanese = DevKitFont.OpenFace(DevKitFont.Japanese);
            using var chinese = DevKitFont.OpenFace(DevKitFont.Chinese);
            if (japanese.FontWeight != DevKitFont.Weight || chinese.FontWeight != DevKitFont.Weight)
                throw new InvalidDataException($"内嵌资源圆体字重应为 {DevKitFont.Weight}。");
            fontInfo = new(true, DevKitFont.Bytes.Length, DevKitFont.Families, japanese.FontWeight, null);
        }
        catch (Exception ex)
        {
            fontInfo = new(false, 0, [], null, ex.Message);
        }

        var ffmpeg = await FfmpegPreviewExporter.ProbeAsync(parsed.GetOption("ffmpeg"), cancellationToken).ConfigureAwait(false);

        string cacheDir = EmbeddedResources.GetUserCacheRoot();
        bool healthy = cpu.Available && scriptInfo.Ready && fontInfo.Ready;
        var report = new
        {
            ok = healthy,
            vulkanReady = vulkan.Available,
            cliVersion = typeof(DoctorCommand).Assembly.GetName().Version?.ToString() ?? "0.3.0",
            engineVersion = ProductVersion.Current,
            sdkVersion = EffectPackageProfiles.V2.SdkVersion,
            os = RuntimeInformation.OSDescription,
            architecture = RuntimeInformation.ProcessArchitecture.ToString(),
            runtime = RuntimeInformation.FrameworkDescription,
            cacheDir,
            backends = new { vulkan, cpu },
            scriptSdk = scriptInfo,
            embeddedFont = fontInfo,
            ffmpeg,
        };

        if (output.JsonMode)
        {
            output.WriteJson(report);
        }
        else
        {
            output.Info($"MKFX DevKit CLI  engine={ProductVersion.Current}  sdk={EffectPackageProfiles.V2.SdkVersion}  os={RuntimeInformation.OSDescription} ({RuntimeInformation.ProcessArchitecture})");
            output.Info($"  Vulkan : {(vulkan.Available ? $"OK ({vulkan.Vendor} {vulkan.Device} / API {vulkan.ApiVersion})" : $"不可用 ({vulkan.Error})")}");
            output.Info($"  CPU    : {(cpu.Available ? "OK" : $"失败 ({cpu.Error})")}");
            output.Info($"  SDK    : {(scriptInfo.Ready ? $"OK (Roslyn {scriptInfo.CompilerVersion}, {scriptInfo.ReferenceCount} refs, rules={scriptInfo.AnalysisRulesVersion})" : $"失败 ({scriptInfo.Error})")}");
            output.Info($"  缓存   : {cacheDir}");
            output.Info($"  字体   : {(fontInfo.Ready ? $"OK ({fontInfo.Bytes / (1024 * 1024):F1} MiB, 字重: {fontInfo.Weight}, 族: {string.Join(", ", fontInfo.Families)})" : $"失败 ({fontInfo.Error})")}");
            output.Info($"  FFmpeg : {(ffmpeg.Available ? $"OK ({ffmpeg.VersionLine}; vp9={ffmpeg.HasLibVpxVp9}, x264={ffmpeg.HasLibX264})" : $"未检测到 ({ffmpeg.Error}) — 仍可用 webp/png-seq/contact-sheet")}");
        }

        return healthy ? ExitCodes.Success : ExitCodes.EnvironmentError;
    }

    private static BackendProbeInfo ProbeBackend(string backend, CancellationToken ct)
    {
        try
        {
            var info = RuntimeRenderBackendProbe.Probe(backend, ct);
            return new(true, info.Backend, info.Vendor, info.Device, info.Driver, info.ApiVersion, null);
        }
        catch (Exception ex)
        {
            return new(false, backend, null, null, null, null, ex.Message);
        }
    }

    private sealed record BackendProbeInfo(bool Available, string Backend, string? Vendor, string? Device, string? Driver, string? ApiVersion, string? Error);
    private sealed record ScriptIdentityInfo(bool Ready, string? RefsDir, string? CompilerVersion, string? EngineIdentity, string? AnalysisRulesVersion, int ReferenceCount, string? SdkHashPrefix, string? Error);
    private sealed record FontDoctorInfo(bool Ready, long Bytes, IReadOnlyList<string> Families, int? Weight, string? Error);
}
