using System.Security.Cryptography;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

public sealed class AudioMatrixTests
{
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
    [InlineData("original", 1, 1)]
    [InlineData("instrumental", 0, 1)]
    [InlineData("backing", 0, 2)]
    public void PlannerOnlyIncludesRequiredSeparationStages(string recipe, int semitones, int stages)
    {
        var plan = AudioExportPlanner.Create(new("separateFiles", [new(recipe, semitones)]));
        Assert.Equal(stages, plan.SeparationStages.Length);
    }

    [Fact]
    public void ShiftedOriginalAndUnshiftedAccompanimentShareStageOne()
    {
        var plan = AudioExportPlanner.Create(new("separateFiles", [new("original", -3), new("original", 0), new("instrumental", 0)]));
        Assert.Equal(["stage1"], plan.SeparationStages);
        Assert.Equal([new("inst", -3), new("vocals", -3)], plan.StemShifts);
        Assert.Equal(3, plan.OutputFileCount);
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
