namespace MakoKaraGenerator.MkfxCli.Cli;

internal static class ExitCodes
{
    internal const int Success = 0;
    internal const int ValidationFailed = 1;
    internal const int UsageError = 2;
    internal const int EnvironmentError = 3;
    internal const int Cancelled = 130;
}

internal sealed class CliUsageException(string message) : Exception(message);

internal sealed class CliEnvironmentException(string message, Exception? inner = null) : Exception(message, inner);

internal sealed class ParsedArgs
{
    private readonly Dictionary<string, List<string>> _options;
    private readonly HashSet<string> _flags;
    private readonly List<string> _positionals;

    private ParsedArgs(Dictionary<string, List<string>> options, HashSet<string> flags, List<string> positionals)
    {
        _options = options;
        _flags = flags;
        _positionals = positionals;
    }

    internal IReadOnlyList<string> Positionals => _positionals;

    internal bool HasFlag(string name) => _flags.Contains(name);

    internal string? GetOption(string name)
        => _options.TryGetValue(name, out var values) && values.Count > 0 ? values[^1] : null;

    internal IReadOnlyList<string> GetOptions(string name)
        => _options.TryGetValue(name, out var values) ? values : [];

    internal int? GetInt(string name)
    {
        string? raw = GetOption(name);
        if (raw is null) return null;
        if (!int.TryParse(raw, System.Globalization.CultureInfo.InvariantCulture, out int value))
            throw new CliUsageException($"参数 --{name} 需要整数，当前值：{raw}");
        return value;
    }

    internal long? GetDurationMs(string name)
    {
        string? raw = GetOption(name);
        if (raw is null) return null;
        return ParseDurationMs(raw, name);
    }

    internal static long ParseDurationMs(string raw, string optionName)
    {
        string trimmed = raw.Trim().ToLowerInvariant();
        if (trimmed.EndsWith("ms", StringComparison.Ordinal))
        {
            if (double.TryParse(trimmed[..^2], System.Globalization.CultureInfo.InvariantCulture, out double ms) && double.IsFinite(ms))
                return (long)Math.Round(ms);
        }
        else if (trimmed.EndsWith('s'))
        {
            if (double.TryParse(trimmed[..^1], System.Globalization.CultureInfo.InvariantCulture, out double sec) && double.IsFinite(sec))
                return (long)Math.Round(sec * 1000.0);
        }
        else if (double.TryParse(trimmed, System.Globalization.CultureInfo.InvariantCulture, out double plainMs) && double.IsFinite(plainMs))
        {
            return (long)Math.Round(plainMs);
        }

        throw new CliUsageException($"参数 --{optionName} 需要时长（如 3250ms、3.25s 或毫秒数），当前值：{raw}");
    }

    internal static ParsedArgs Parse(
        ReadOnlySpan<string> args,
        IReadOnlySet<string> allowedFlags,
        IReadOnlySet<string> allowedValueOptions,
        IReadOnlyDictionary<string, string>? shortAliases = null)
    {
        Dictionary<string, List<string>> options = new(StringComparer.Ordinal);
        HashSet<string> flags = new(StringComparer.Ordinal);
        List<string> positionals = [];
        bool restPositional = false;

        for (int i = 0; i < args.Length; i++)
        {
            string arg = args[i];
            if (restPositional)
            {
                positionals.Add(arg);
                continue;
            }

            if (arg == "--")
            {
                restPositional = true;
                continue;
            }

            if (arg.StartsWith("--", StringComparison.Ordinal))
            {
                string body = arg[2..];
                int eq = body.IndexOf('=');
                string key = eq >= 0 ? body[..eq] : body;
                string? inlineVal = eq >= 0 ? body[(eq + 1)..] : null;

                if (allowedFlags.Contains(key))
                {
                    if (inlineVal is not null)
                        throw new CliUsageException($"开关参数 --{key} 不接受赋值。");
                    flags.Add(key);
                }
                else if (allowedValueOptions.Contains(key))
                {
                    string val;
                    if (inlineVal is not null)
                    {
                        val = inlineVal;
                    }
                    else
                    {
                        if (i + 1 >= args.Length)
                            throw new CliUsageException($"参数 --{key} 缺少取值。");
                        val = args[++i];
                    }
                    if (!options.TryGetValue(key, out var list))
                    {
                        list = [];
                        options[key] = list;
                    }
                    list.Add(val);
                }
                else
                {
                    throw new CliUsageException($"不支持的参数：--{key}");
                }
            }
            else if (arg.Length == 2 && arg[0] == '-' && shortAliases is not null && shortAliases.TryGetValue(arg[1..], out string? mapped))
            {
                if (allowedFlags.Contains(mapped))
                {
                    flags.Add(mapped);
                }
                else if (allowedValueOptions.Contains(mapped))
                {
                    if (i + 1 >= args.Length)
                        throw new CliUsageException($"参数 {arg} (--{mapped}) 缺少取值。");
                    if (!options.TryGetValue(mapped, out var list))
                    {
                        list = [];
                        options[mapped] = list;
                    }
                    list.Add(args[++i]);
                }
                else
                {
                    throw new CliUsageException($"不支持的参数：{arg}");
                }
            }
            else if (arg.StartsWith('-') && arg.Length > 1)
            {
                throw new CliUsageException($"不支持的短参数：{arg}");
            }
            else
            {
                positionals.Add(arg);
            }
        }

        return new ParsedArgs(options, flags, positionals);
    }
}
