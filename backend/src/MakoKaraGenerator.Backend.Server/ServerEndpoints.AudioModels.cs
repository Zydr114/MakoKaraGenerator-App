using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal static partial class ServerEndpoints
{
    private static void ConfigureAudioModelEndpoints(WebApplication app)
    {
        if (app.Services.GetService<AudioModelStore>() is not { } models) return;
        app.MapGet("/api/v1/audio-models", () => Results.Json(models.Read()));
        app.MapPost("/api/v1/audio-models", async (HttpRequest request) =>
        {
            var (input, error) = await ReadJsonAsync<MdxModelDto>(request);
            if (error is not null) return error;
            return await AudioModelResult(() => Task.FromResult(models.Register(input!)));
        });
        app.MapPost("/api/v1/audio-models/{id}/content", (string id, HttpRequest request) =>
            AudioModelResult(() => models.ImportAsync(id, request.Body, request.HttpContext.RequestAborted)));
        app.MapPost("/api/v1/audio-models/{id}/download", (string id, HttpRequest request) =>
            AudioModelResult(() => models.DownloadAsync(id, request.HttpContext.RequestAborted)));
        app.MapPost("/api/v1/audio-export-plan", async (HttpRequest request) =>
        {
            var (input, error) = await ReadJsonAsync<AudioMatrixDto>(request);
            if (error is not null) return error;
            try { return Results.Json(AudioExportPlanner.Create(input!)); }
            catch (ArgumentException failure) { return Error(new(BackendErrorCode.InvalidRequest, failure.Message, "audioMatrix"), 422); }
        });
    }

    private static async Task<IResult> AudioModelResult(Func<Task<AudioModelStateDto>> operation)
    {
        try { return Results.Json(await operation().ConfigureAwait(false)); }
        catch (ArgumentException error) { return Error(new(BackendErrorCode.InvalidRequest, error.Message, "model"), 422); }
        catch (Exception error) when (error is IOException or HttpRequestException or UnauthorizedAccessException)
        { return Error(new(BackendErrorCode.InvalidRequest, "模型准备失败。" + error.Message, "model"), 422); }
    }
}
