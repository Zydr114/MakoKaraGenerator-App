using System.Text.Json;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed partial class BackendPresetApplicationCommandTests
{
    private static readonly DateTimeOffset Now = new(2026, 10, 16, 0, 0, 0, TimeSpan.Zero);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    [Fact]
    public async Task 严格命令可从固定模板快照应用并支持撤销重做与CAS门禁()
    {
        await using Fixture f = await Fixture.CreateAsync();
        TemplateListResponse builtin = (await f.Registry.ReadTemplatesAsync("builtin", null)).Response!;
        TemplateSummaryDto template = builtin.Templates[0];
        var apply = new ApplyPresetApplicationCommandDto("builtin", template.TemplateId, builtin.Revision,
            [new("project")], null);

        ProjectCommandResponse accepted = AssertAccepted(await f.Command("0", apply));
        Assert.True(accepted.Changed);
        Assert.Single(f.SessionProject.PresetApplications.Items);
        Assert.Equal(template.TemplateId, Assert.Single(f.SessionProject.PresetApplications.Items).Snapshot.Id);

        ProjectCommandExecutionResult stale = await f.Command("0", apply);
        Assert.Equal(BackendErrorCode.RevisionConflict, stale.Error?.Code);

        ProjectCommandResponse undone = AssertAccepted(await f.Command(accepted.ProjectRevision, new("history.undo")));
        Assert.True(undone.Changed);
        Assert.Empty(f.SessionProject.PresetApplications.Items);
        ProjectCommandResponse redone = AssertAccepted(await f.Command(undone.ProjectRevision, new("history.redo")));
        Assert.Single(f.SessionProject.PresetApplications.Items);
        Assert.Equal(redone.ProjectRevision, f.SessionRevision);
    }

    [Fact]
    public async Task 更新保留应用身份种子启停且移除不删除固定快照资源()
    {
        await using Fixture f = await Fixture.CreateAsync();
        TemplateListResponse builtin = (await f.Registry.ReadTemplatesAsync("builtin", null)).Response!;
        TemplateSummaryDto template = builtin.Templates[0];
        ProjectCommandResponse applied = AssertAccepted(await f.Command("0", new ApplyPresetApplicationCommandDto(
            "builtin", template.TemplateId, builtin.Revision, [new("project")], null)));
        PresetApplication before = Assert.Single(f.SessionProject.PresetApplications.Items);
        ProjectCommandResponse disabled = AssertAccepted(await f.Command(applied.ProjectRevision,
            new SetPresetApplicationEnabledCommandDto(before.Id, false)));
        PresetApplication disabledApplication = Assert.Single(f.SessionProject.PresetApplications.Items);
        Assert.False(disabledApplication.Enabled);

        ProjectCommandResponse updated = AssertAccepted(await f.Command(disabled.ProjectRevision,
            new UpdatePresetApplicationCommandDto(before.Id, "builtin", template.TemplateId, builtin.Revision, null)));
        PresetApplication after = Assert.Single(f.SessionProject.PresetApplications.Items);
        Assert.Equal(before.Id, after.Id);
        Assert.Equal(disabledApplication.Enabled, after.Enabled);
        Assert.Equal(before.Identities, after.Identities);

        ProjectCommandResponse removed = AssertAccepted(await f.Command(updated.ProjectRevision,
            new RemovePresetApplicationCommandDto([before.Id])));
        Assert.Empty(f.SessionProject.PresetApplications.Items);
        Assert.Equal(removed.ProjectRevision, f.SessionRevision);
    }

    [Fact]
    public void 严格分型拒绝缺字段未知库和额外字段()
    {
        Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<ProjectCommandDto>(
            "{\"type\":\"presetApplications.apply\",\"templateId\":\"x\",\"templateRevision\":\"missing\",\"targets\":[]}", Json));
        Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<ProjectCommandDto>(
            "{\"type\":\"presetApplications.setEnabled\",\"applicationId\":\"x\",\"enabled\":true,\"extra\":1}", Json));
        Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<ProjectCommandDto>(
            "{\"type\":\"presetApplications.apply\",\"templateLibraryId\":\"other\",\"templateId\":\"x\",\"templateRevision\":\"missing\",\"targets\":[{\"kind\":\"project\"}]}", Json));
    }

    [Fact]
    public async Task 工程配方覆写和复制使用固定包并可独立恢复与撤销()
    {
        await using Fixture f = await Fixture.CreateAsync();
        var package = MixedEffectPackageFixture.MaterialContents();
        TemplateEffectRecipe Recipe(string id) => new(id, id, TemplateEffectTarget.Application,
            package.PackageId, package.Revision, "controller", EffectParameterOverrides.Parse("""{"amount":0.2}"""));
        var template = StyleTemplate.Create("test", "测试", StyleTemplateKind.Composite, LyricStyle.Default,
            [LyricStyleProperty.Opacity], [Recipe("one"), Recipe("two")], [package]);
        Assert.True(PresetApplicationsEditor.TryApply(f.SessionProject, template, [new(ProjectEffectBindingKind.Project)],
            null, out var project, out string reason), reason);
        f.Session.Workspace.Replace(project);
        string id = Assert.Single(project.PresetApplications.Items).Id;
        string session = f.Session.ProjectSessionId;
        Assert.False((await f.Command("0", new PatchRecipeOverrideCommandDto(id, "one", null, """{"amount":2}"""))).Accepted);
        AssertAccepted(await f.Command("0", new PatchRecipeOverrideCommandDto(id, "one", false, """{"amount":0.7}""")));
        var summary = (await f.Registry.ReadPresetApplicationsAsync("client", session, "1")).Response!;
        Assert.True(Assert.Single(summary.Applications).Snapshot.HasRecipeOverrides);
        var detail = (await f.Registry.ReadPresetApplicationRecipesAsync("client", session, "1", id)).Response!;
        Assert.Equal("amount", Assert.Single(Assert.Single(detail.Packages).Parameters).Id);
        Assert.Equal(2, detail.Recipes.Length);
        Assert.False(detail.Recipes[0].EffectiveEnabled);
        Assert.Equal("""{"amount":0.7}""", detail.Recipes[0].EffectiveParametersJson);
        Assert.False(detail.Recipes[1].HasOverrides);
        var fork = AssertAccepted(await f.Command("1", new ForkPresetToTargetsCommandDto(id, [new("branch", BranchId: "primary")])));
        string copy = Assert.Single(fork.PresetApplicationResult!.ApplicationIds);
        Assert.NotEqual(id, copy);
        AssertAccepted(await f.Command("2", new RestoreRecipeOverrideCommandDto(copy, "one", "amount")));
        var restored = (await f.Registry.ReadPresetApplicationRecipesAsync("client", session, "3", copy)).Response!.Recipes[0];
        Assert.Equal(restored.SnapshotParametersJson, restored.EffectiveParametersJson);
        Assert.False(restored.OverrideEnabled);
        AssertAccepted(await f.Command("3", new RestoreRecipeOverrideCommandDto(copy)));
        Assert.Empty(f.SessionProject.PresetApplications.Items.Single(app => app.Id == copy).RecipeOverrides);
        AssertAccepted(await f.Command("4", new("history.undo")));
        Assert.Single(f.SessionProject.PresetApplications.Items.Single(app => app.Id == copy).RecipeOverrides);
        Assert.Equal("""{"amount":0.7}""", f.SessionProject.PresetApplications.Items.Single(app => app.Id == id).RecipeOverrides["one"].Parameters!.Json);

        var before = f.SessionProject;
        var history = f.Session.Workspace.History;
        int undoCount = history.UndoCount, redoCount = history.RedoCount;
        var rejected = await f.Command("5", new ForkPresetToTargetsCommandDto(id, [new("branch", BranchId: "primary")]));
        Assert.Equal(BackendErrorCode.CommandRejected, rejected.Error?.Code);
        Assert.Contains(template.Name, rejected.Error!.Message);
        Assert.Same(before, f.SessionProject);
        Assert.Equal("5", f.SessionRevision);
        Assert.Equal(undoCount, history.UndoCount);
        Assert.Equal(redoCount, history.RedoCount);
    }

    [Fact]
    public async Task 读取已更新配方的默认停用与投影实例一致()
    {
        await using Fixture f = await Fixture.CreateAsync();
        var package = MixedEffectPackageFixture.MaterialContents();
        StyleTemplate Template(bool enabled) => StyleTemplate.Create("test", "测试", StyleTemplateKind.Composite, LyricStyle.Default,
            [LyricStyleProperty.Opacity],
            [new("one", "效果", TemplateEffectTarget.Application, package.PackageId, package.Revision, "controller", enabled: enabled)],
            [package]);
        Assert.True(PresetApplicationsEditor.TryApply(f.SessionProject, Template(true), [new(ProjectEffectBindingKind.Project)],
            null, out var applied, out string reason), reason);
        string id = Assert.Single(applied.PresetApplications.Items).Id;
        Assert.True(PresetApplicationsEditor.TryUpdate(applied, id, Template(false), null, out var updated, out reason), reason);
        f.Session.Workspace.Replace(updated);

        var detail = await f.Registry.ReadPresetApplicationRecipesAsync("client", f.Session.ProjectSessionId, f.SessionRevision, id);

        var recipe = Assert.Single(detail.Response!.Recipes);
        Assert.False(recipe.SnapshotEnabled);
        Assert.Null(recipe.OverrideEnabled);
        Assert.False(recipe.EffectiveEnabled);
        Assert.Equal(recipe.EffectiveEnabled, Assert.Single(PresetApplicationsProjection.Effects(f.SessionProject).Instances).Enabled);
    }

    [Fact]
    public async Task 工程包引用校验会话修订和精确包身份且材质只允许有效区域参数()
    {
        await using Fixture f = await Fixture.CreateAsync();
        var package = MixedEffectPackageFixture.MaterialContents();
        f.Session.Workspace.Replace(f.SessionProject with { Effects = new([package], []) });
        string session = f.Session.ProjectSessionId;
        var reference = new EffectPackageReferenceDto("project", package.PackageId, package.Revision,
            ProjectSessionId: session, ProjectRevision: "0");
        var inspect = await f.Registry.InspectEffectPackageAsync("client", new(Reference: reference));
        Assert.True(inspect.Response!.StructureValid);
        Assert.Equal(BackendErrorCode.SessionNotFound, (await f.Registry.ResolveEffectPackageReferenceAsync("other", reference)).Error!.Code);
        Assert.Equal(BackendErrorCode.RevisionConflict, (await f.Registry.ResolveEffectPackageReferenceAsync("client", reference with { ProjectRevision = "1" })).Error!.Code);
        Assert.Equal(BackendErrorCode.ResourceNotFound, (await f.Registry.ResolveEffectPackageReferenceAsync("client", reference with { PackageId = "missing" })).Error!.Code);
        Assert.Equal(BackendErrorCode.InvalidRequest, (await f.Registry.ResolveEffectPackageReferenceAsync("client", reference with { PackageAssetId = "asset" })).Error!.Code);
        var target = new ProjectStyleTargetDto();
        var material = new PackageStyleMaterialDto(package.PackageId, package.Revision, "ink", """{"amount":0.8}""");
        PatchStylesCommandDto Fill(StyleMaterialDto value) => new([target], [new StyleUnsungFillChangeDto(value)]);
        Assert.False((await f.Command("0", Fill(material with { ParametersJson = """{"amount":4}""" }))).Accepted);
        Assert.False((await f.Command("0", Fill(material with { ExportId = "controller" }))).Accepted);
        Assert.False((await f.Command("0", Fill(material with { PackageId = "missing" }))).Accepted);
        AssertAccepted(await f.Command("0", Fill(material)));
        var style = (await f.Registry.ReadStyleAsync("client", session, "1", target)).Response!;
        Assert.Equal(material, Assert.IsType<StyleUnsungFillChangeDto>(Assert.Single(style.Local)).Value);
        var resolved = (await f.Registry.ReadResolvedStyleAsync("client", session, "1", null, null, targetKind: "project")).Response!;
        Assert.Equal(material, resolved.Style.Unsung.Fill);
        AssertAccepted(await f.Command("1", Fill(new SolidStyleMaterialDto(new(1, 2, 3, 255)))));
        AssertAccepted(await f.Command("2", new RestoreStylesCommandDto([target], ["unsung.fill"])));
        Assert.Null(f.SessionProject.StyleOverride);
    }

    private static ProjectCommandResponse AssertAccepted(ProjectCommandExecutionResult result)
    {
        Assert.True(result.Accepted, $"{result.Error?.Code}: {result.Error?.Field}: {result.Error?.Message}");
        return result.Response!;
    }

    private sealed class Fixture : IAsyncDisposable
    {
        private readonly TemporaryDirectory _directory;
        internal ProjectSessionRegistry Registry { get; }
        internal ProjectSession Session { get; }
        internal string SessionRevision => ((ProjectSessionSummaryResponse)Registry.ReadSummaryAsync("client", Session.ProjectSessionId).GetAwaiter().GetResult()!).ProjectRevision;
        internal Project SessionProject => Session.Workspace.Project;

        private Fixture(TemporaryDirectory directory, ProjectSessionRegistry registry, ProjectSession session) =>
            (_directory, Registry, Session) = (directory, registry, session);

        internal static async Task<Fixture> CreateAsync(int receiptBytes = 65536)
        {
            TemporaryDirectory directory = new();
            ResourceStore resources = new(new() { ResourceRoot = directory.Path });
            StoredAsset lyrics = await resources.UploadAsync("client", "song.lrc", "text/plain", new MemoryStream("[00:00.00]甲\n"u8.ToArray()));
            string wavPath = directory.FilePath("song.wav");
            WavWriter.Write(wavPath, WavWriter.BuildSegmentedTone(8000, (0.25, 0.5f)), 8000);
            StoredAsset audio = await resources.UploadAsync("client", "song.wav", "audio/wav", new MemoryStream(await File.ReadAllBytesAsync(wavPath)));
            WaveformPeakBuilder peaks = new();
            peaks.Append(new float[2000]);
            LoadedWaveform waveform = new(new AudioStreamInfo(250000, 8000, 1, "pcm", "wav"), peaks.Build(8000));
            ProjectSessionRegistry registry = new("host", resources, new((_, _) => Task.FromResult<LoadedWaveform?>(waveform)), new FixedClock(), commandRetention: new() { MaxReceiptBytes = receiptBytes });
            registry.ConfigurePersistence(new() { StateRoot = Path.Combine(directory.Path, "state") });
            registry.ConfigureTemplateLibrary();
            ProjectSessionCreateResult created = await registry.CreateAsync("client", new("preset", audio.AssetId, lyrics.AssetId));
            Assert.True(created.Accepted, created.Error?.ToString());
            ProjectSession session = created.Session!;
            return new(directory, registry, session);
        }

        internal string SaveTemplate(StyleTemplate template)
        {
            string index = StyleTemplateLibrary.ResolvePath(LibraryStoragePath.ForCurrentSdk(_directory.FilePath("state")));
            MakoKaraGenerator.Core.Persistence.StyleTemplateLibrary.Save(index, [template]);
            return Registry.ReadTemplatesAsync("personal", null).GetAwaiter().GetResult().Response!.Revision;
        }

        internal Task<ProjectCommandExecutionResult> Command(string revision, ProjectCommandDto command) =>
            Registry.ExecuteCommandAsync("client", Session.ProjectSessionId,
                new(revision, command, Guid.NewGuid().ToString("N"), "host", Now.AddMinutes(1)));
        public async ValueTask DisposeAsync()
        {
            await Registry.DisposeAsync();
            _directory.Dispose();
        }

        private sealed class FixedClock : TimeProvider
        {
            public override DateTimeOffset GetUtcNow() => Now;
        }
    }
}
