using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

public sealed class AudioMatrixTests
{
    [Fact]
    public void ProgressAndReportDeviceFieldsRoundTripAndOmitNulls()
    {
        var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        var progress = new BackendJobProgressDto("separating-vocals", 0, 90,
            PhaseDevice: "CPU", PhaseStep: 1, PhaseTotalSteps: 2, PhaseEtaSeconds: 12.5);
        var plan = new AudioExportPlanDto([], [], [], 1, 0, 1);
        var report = new AudioMatrixReportDto("multitrack", plan, [], [], SeparationDevice: "CPU");

        string progressJson = JsonSerializer.Serialize(progress, options);
        using var progressDocument = JsonDocument.Parse(progressJson);
        Assert.Equal("CPU", progressDocument.RootElement.GetProperty("phaseDevice").GetString());
        Assert.Equal(1, progressDocument.RootElement.GetProperty("phaseStep").GetInt32());
        Assert.Equal(2, progressDocument.RootElement.GetProperty("phaseTotalSteps").GetInt32());
        Assert.Equal(12.5, progressDocument.RootElement.GetProperty("phaseEtaSeconds").GetDouble());
        Assert.Equal(progress, JsonSerializer.Deserialize<BackendJobProgressDto>(progressJson, options));

        string reportJson = JsonSerializer.Serialize(report, options);
        using var reportDocument = JsonDocument.Parse(reportJson);
        Assert.Equal("CPU", reportDocument.RootElement.GetProperty("separationDevice").GetString());
        Assert.Equal("CPU", JsonSerializer.Deserialize<AudioMatrixReportDto>(reportJson, options)!.SeparationDevice);

        string oldProgressJson = JsonSerializer.Serialize(new BackendJobProgressDto("preparing-audio", 0, 90), options);
        using var oldProgressDocument = JsonDocument.Parse(oldProgressJson);
        foreach (string name in new[] { "phaseDevice", "phaseStep", "phaseTotalSteps", "phaseEtaSeconds" })
            Assert.False(oldProgressDocument.RootElement.TryGetProperty(name, out _));
        var oldProgress = JsonSerializer.Deserialize<BackendJobProgressDto>(oldProgressJson, options)!;
        Assert.Null(oldProgress.PhaseDevice);
        Assert.Null(oldProgress.PhaseStep);
        Assert.Null(oldProgress.PhaseTotalSteps);
        Assert.Null(oldProgress.PhaseEtaSeconds);

        string oldReportJson = JsonSerializer.Serialize(report with { SeparationDevice = null }, options);
        using var oldReportDocument = JsonDocument.Parse(oldReportJson);
        Assert.False(oldReportDocument.RootElement.TryGetProperty("separationDevice", out _));
        Assert.Null(JsonSerializer.Deserialize<AudioMatrixReportDto>(oldReportJson, options)!.SeparationDevice);
    }

    [Fact]
    public void PlannerDeduplicatesCellsAndStemPitchDependencies()
    {
        var matrix = new AudioMatrixDto("multitrack", [new("backing", 2), new("guide", 2), new("instrumental", 2), new("backing", 2)]);
        var plan = AudioExportPlanner.Create(matrix);
        Assert.Equal(3, plan.Tracks.Length);
        Assert.Equal(["stage1", "stage2"], plan.SeparationStages);
        Assert.Equal(3, plan.StemShifts.Length);
        Assert.Equal(1, plan.VideoRenderCount);
        Assert.Equal(1, plan.OutputFileCount);
    }

    [Theory]
    [InlineData("original", 0, 0)]
    [InlineData("original", 1, 0)]
    [InlineData("instrumental", 0, 1)]
    [InlineData("backing", 0, 2)]
    public void PlannerOnlyIncludesRequiredSeparationStages(string recipe, int semitones, int stages)
    {
        var plan = AudioExportPlanner.Create(new("separateFiles", [new(recipe, semitones)]));
        Assert.Equal(stages, plan.SeparationStages.Length);
    }

    [Fact]
    public void OnlyAccompanimentRequiresStageOneAlongsideShiftedOriginal()
    {
        var plan = AudioExportPlanner.Create(new("separateFiles", [new("original", -3), new("original", 0), new("instrumental", 0)]));
        Assert.Equal(["stage1"], plan.SeparationStages);
        Assert.Equal([new("mix", -3)], plan.StemShifts);
        Assert.Equal(3, plan.OutputFileCount);
    }

    [Fact]
    public void ShiftedOriginalUsesMixEvenWhenOtherTracksNeedBothModels()
    {
        var matrix = new AudioMatrixDto("multitrack", [new("original", 3), new("original", 3), new("guide", 3)]);
        var plan = AudioExportPlanner.Create(matrix);
        Assert.Equal(["stage1", "stage2"], plan.SeparationStages);
        Assert.Equal([new("mix", 3), new("inst", 3), new("backing", 3), new("lead", 3)], plan.StemShifts);
        Assert.Equal(2, plan.AudioEncodeCount);
    }

    [Fact]
    public void EqualVocalGainsUseFullVocalsEvenWhenOtherRecipesNeedStageTwo()
    {
        var matrix = new AudioMatrixDto("multitrack", [new("guide", 2), new("backing", 0)], BackingGainDb: -6, GuideGainDb: -6);
        var plan = AudioExportPlanner.Create(matrix);
        Assert.Equal(["stage1", "stage2"], plan.SeparationStages);
        Assert.Equal([new("inst", 2), new("vocals", 2)], plan.StemShifts);
    }

    [Fact]
    public void MutedVocalsAvoidSecondStageAndIdenticalRecipeEncoding()
    {
        var plan = AudioExportPlanner.Create(new("separateFiles", [new("backing", 0), new("guide", 0), new("instrumental", 0)],
            BackingGainDb: -60, GuideGainDb: -60));
        Assert.Single(plan.SeparationStages);
        Assert.Equal(1, plan.AudioEncodeCount);
        Assert.Equal(3, plan.OutputFileCount);
        Assert.Empty(plan.StemShifts);
    }

    [Fact]
    public void InvalidSelectionsAreRejectedBeforeMediaWork()
    {
        Assert.Throws<ArgumentException>(() => AudioExportPlanner.Create(new("multitrack", [])));
        Assert.Throws<ArgumentException>(() => AudioExportPlanner.Create(new("multitrack", [new("original", 13)])));
        Assert.Throws<ArgumentException>(() => AudioExportPlanner.Create(new("multitrack", [new("guide", 0)], GuideGainDb: double.NaN)));
    }

    [Fact]
    public async Task DelegatedPublicationChecksAuthorityAndTrustsOnlyBundledDownloadIds()
    {
        using TemporaryDirectory temp = new();
        var store = new AudioModelStore(temp.Path);
        var model = new MdxModelDto("local", "Local", WorkerProtocol.ComputeSha256([1, 2, 3]),
            5120, 2048, 256, 1, "Instrumental", "stage1");
        Assert.True(store.IsBundledDownload("uvr-inst-hq3"));
        Assert.False(store.IsBundledDownload(model.Id));
        Assert.Throws<ResourceStoreException>(() => store.Register(model, () => false));
        Assert.Throws<ArgumentException>(() => store.Get(model.Id));
        store.Register(model, () => true);
        int checks = 0;
        await Assert.ThrowsAsync<ResourceStoreException>(() => store.ImportAsync(model.Id, new MemoryStream([1, 2, 3]),
            CancellationToken.None, () => ++checks == 1));
        Assert.False(store.IsAvailable(model));
        Assert.Empty(Directory.GetFiles(Path.Combine(temp.Path, "audio-models"), "*.part"));
        await Assert.ThrowsAsync<ResourceStoreException>(() => store.DownloadAsync("uvr-inst-hq3", CancellationToken.None, () => false));

        // A manually changed profile cannot turn an uploaded model into an alternate network origin.
        var metadata = Path.Combine(temp.Path, "audio-models", model.Id + ".json");
        File.WriteAllBytes(metadata, JsonSerializer.SerializeToUtf8Bytes(model with { DownloadUrl = "https://example.invalid/model" }));
        var restarted = new AudioModelStore(temp.Path);
        Assert.False(restarted.IsBundledDownload(model.Id));
        await Assert.ThrowsAsync<ArgumentException>(() => restarted.DownloadAsync(model.Id, CancellationToken.None, () => true));
    }

    [Fact]
    public async Task ModelImportsCheckFullShaAndPublishAtomically()
    {
        string root = Path.Combine(Path.GetTempPath(), "mako-model-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var store = new AudioModelStore(root);
            byte[] source = [1, 2, 3, 4];
            var model = new MdxModelDto("fixture", "Fixture", Convert.ToHexStringLower(SHA256.HashData(source)),
                5120, 2048, 256, 1, "Instrumental", "stage1");
            store.Register(model);
            await Assert.ThrowsAsync<IOException>(() => store.ImportAsync(model.Id, new MemoryStream([5, 6]), CancellationToken.None));
            Assert.False(store.IsAvailable(model));
            var imports = await Task.WhenAll(store.ImportAsync(model.Id, new MemoryStream(source), CancellationToken.None),
                store.ImportAsync(model.Id, new MemoryStream(source), CancellationToken.None));
            Assert.All(imports, result => Assert.True(result.Available));
            await store.VerifyAsync(model, CancellationToken.None);
            Assert.Empty(Directory.GetFiles(Path.Combine(root, "audio-models"), "*.part"));
            var restarted = new AudioModelStore(root);
            Assert.Equal(model, restarted.Get(model.Id));
            Assert.Throws<ArgumentException>(() => restarted.Register(model with { Nfft = 6144 }));
        }
        finally { Directory.Delete(root, recursive: true); }
    }
}
