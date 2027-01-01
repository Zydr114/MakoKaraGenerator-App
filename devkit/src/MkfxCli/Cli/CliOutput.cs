using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace MakoKaraGenerator.MkfxCli.Cli;

internal sealed class CliOutput(bool jsonMode, bool quiet, bool verbose)
{
    internal static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    internal bool JsonMode { get; } = jsonMode;
    internal bool Quiet { get; } = quiet;
    internal bool Verbose { get; } = verbose;

    internal void Info(string message)
    {
        if (Quiet) return;
        // JSON 模式下进度/诊断消息走 stderr，确保 stdout 是纯净可解析 JSON
        TextWriter target = JsonMode ? Console.Error : Console.Out;
        target.WriteLine(message);
    }

    internal void Detail(string message)
    {
        if (!Verbose || Quiet) return;
        TextWriter target = JsonMode ? Console.Error : Console.Out;
        target.WriteLine(message);
    }

    internal void Error(string message)
    {
        Console.Error.WriteLine(message);
    }

    internal void WriteJson<T>(T payload)
    {
        // 管道中的 JSON 固定为 UTF-8。Windows 旧代码页可能把弯引号转成未转义的双引号。
        if (Console.IsOutputRedirected)
        {
            using Stream stdout = Console.OpenStandardOutput();
            JsonSerializer.Serialize(stdout, payload, JsonOptions);
            stdout.WriteByte((byte)'\n');
            return;
        }

        string text = JsonSerializer.Serialize(payload, JsonOptions);
        Console.Out.WriteLine(text);
    }
}
