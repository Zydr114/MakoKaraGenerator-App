using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.StyleExpressions;

namespace MakoKaraGenerator.Backend.Server;

internal static partial class ServerEndpoints
{
    private static async Task<IResult> EvaluateStyleExpressionAsync(HttpRequest request)
    {
        var (input, error) = await ReadBoundedStrictJsonAsync<StyleExpressionEvaluateRequestDto>(request, 32 * 1024, StrictGpuRequestJson);
        if (error is not null) return error;
        return Result(EvaluateStyleExpression(input!));
    }

    internal static BackendOperationResult<StyleExpressionEvaluateResponseDto> EvaluateStyleExpression(StyleExpressionEvaluateRequestDto input)
    {
        if (input.ExpectedResult is not ("color" or "stops") || input.Source is null)
            return BackendOperationResult<StyleExpressionEvaluateResponseDto>.Rejected(new(BackendErrorCode.InvalidRequest, "必须指定源码及 color 或 stops 结果类型。"));
        if (input.Source.Length > StyleEditingLimits.MaxExpressionLength || input.Scenarios is { Length: > 8 }
            || input.Scenarios?.Any(group => group is { Length: > 16 }) == true)
            return BackendOperationResult<StyleExpressionEvaluateResponseDto>.Rejected(new(BackendErrorCode.ResourceTooLarge, "表达式源码或预览情境超过预算。"));
        if (input.Scenarios?.Any(group => group is null || group.Any(color => color is null)) == true)
            return BackendOperationResult<StyleExpressionEvaluateResponseDto>.Rejected(new(BackendErrorCode.InvalidRequest, "情境与情境颜色不能为空值。"));
        var kind = input.ExpectedResult == "color" ? StyleExpressionResultKind.Color : StyleExpressionResultKind.Stops;
        if (!StyleExpression.TryParse(input.Source, kind, out var expression, out var diagnostics))
            return BackendOperationResult<StyleExpressionEvaluateResponseDto>.Success(new(false, false, Diagnostics(diagnostics), []));
        var scenarios = input.Scenarios ?? WorkshopPalette.StandardScenarios();
        var results = scenarios.Select(group =>
        {
            var colors = group.Select(WorkshopPalette.CoreColor).ToArray();
            if (kind == StyleExpressionResultKind.Color)
            {
                bool valid = expression.TryEvaluateColor(colors, out var color, out var errors);
                return new StyleExpressionScenarioResultDto(valid, valid ? Dto(color) : null, null, false, Diagnostics(errors));
            }
            if (!expression.TryEvaluateStops(colors, out var stops, out var issues))
                return new(false, null, null, false, Diagnostics(issues));
            bool solid = GradientSpec.TryGetSolidColor(stops.AsSpan(), out var solidColor);
            return new(true, solid ? Dto(solidColor) : null,
                [.. stops.Select(s => new StyleGradientStopDto(s.Offset, Dto(s.Color)))], solid, []);
        }).ToArray();
        return BackendOperationResult<StyleExpressionEvaluateResponseDto>.Success(new(results.All(result => result.Valid), expression.UsesPerformer, [], results));
    }

    private static StyleColorDto Dto(RgbaColor color) => new(color.Red, color.Green, color.Blue, color.Alpha);

    private static StyleExpressionDiagnosticDto[] Diagnostics(IEnumerable<StyleExpressionDiagnostic> diagnostics) =>
        [.. diagnostics.Select(d => new StyleExpressionDiagnosticDto(d.Code, d.Message, d.Offset, d.Length))];
}

internal static class WorkshopPalette
{
    private static readonly StyleColorDto[] Defaults = [new(255, 102, 170, 255), new(76, 141, 255, 255), new(61, 220, 151, 255)];
    internal static StyleColorDto[][] StandardScenarios() => [[], Defaults[..1], Defaults[..2], Defaults[..3]];
    internal static RgbaColor CoreColor(StyleColorDto c) => new(c.Red, c.Green, c.Blue, c.Alpha);

    internal static bool TryResolve(WorkshopSimulatedPerformersDto? simulated, out RgbaColor[] colors)
    {
        colors = [];
        if (simulated is null) return true;
        int count = simulated.Mode switch
        {
            "none" => 0, "solo" => 1, "duet" => 2, "trio" => 3,
            "custom" when simulated.Colors is null => Defaults.Length,
            "custom" when simulated.Colors is { Length: >= 1 and <= 16 } custom => custom.Length,
            _ => -1,
        };
        if (count < 0 || simulated.Colors is { } supplied && (supplied.Length != count || supplied.Any(c => c is null))) return false;
        colors = (simulated.Colors ?? Defaults[..count]).Select(CoreColor).ToArray();
        return true;
    }
}
