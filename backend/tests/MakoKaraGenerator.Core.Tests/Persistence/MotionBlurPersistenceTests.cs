using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Core.Tests.Persistence;

public sealed class MotionBlurPersistenceTests
{
    [Theory]
    [InlineData(false, 180, 8)]
    [InlineData(true, 0, 1)]
    [InlineData(true, 237.5, 5)]
    [InlineData(true, 360, 16)]
    public void 工程快门默认关闭且按值往返(bool enabled, double angle, int samples)
    {
        using TemporaryDirectory directory = new();
        var defaults = new Composition().MotionBlur;
        Assert.Equal((false, 180d, 8, MotionBlurSamplePattern.Uniform),
            (defaults.Enabled, defaults.ShutterAngle, defaults.SampleCount, defaults.SamplePattern));
        var setting = new MotionBlurSettings { Enabled = enabled, ShutterAngle = angle, SampleCount = samples };
        var project = Project.Create("快门", new() { MotionBlur = setting });
        Assert.True(project.Composition.IsValid);
        ProjectStore.Save(project, directory.Path);
        var json = JsonNode.Parse(File.ReadAllText(Path.Combine(directory.Path, ProjectJson.ProjectFileName)))!;
        Assert.Equal(42, json["schemaVersion"]!.GetValue<int>());
        var saved = json["composition"]!["motionBlur"]!.AsObject();
        Assert.Equal(4, saved.Count);
        Assert.Equal("Uniform", saved["samplePattern"]!.GetValue<string>());
        var loaded = ProjectStore.Load(directory.Path);
        Assert.False(loaded.Report.HasErrors, loaded.Report.ToSummary());
        Assert.Equal(project, loaded.Project);
    }

    [Theory]
    [InlineData(0, 0, 0)]
    [InlineData(180, 17, 0)]
    [InlineData(double.NaN, 8, 0)]
    [InlineData(double.PositiveInfinity, 8, 0)]
    [InlineData(-1, 8, 0)]
    [InlineData(361, 8, 0)]
    [InlineData(180, 8, 1)]
    public void 关闭时也阻断非法参数且不写盘(double angle, int count, int pattern)
    {
        using TemporaryDirectory directory = new();
        var project = Project.Create("invalid", new() { MotionBlur = new()
            { ShutterAngle = angle, SampleCount = count, SamplePattern = (MotionBlurSamplePattern)pattern } });
        Assert.False(project.Composition.IsValid);
        Assert.Contains(ProjectValidator.Validate(project, ValidationContext.Export).Issues,
            item => item.Code == DiagnosticCode.InvalidMotionBlur && item.Severity == IssueSeverity.Error);
        Assert.Throws<EffectPackageException>(() => ProjectStore.Save(project, directory.Path));
        Assert.Empty(Directory.EnumerateFileSystemEntries(directory.Path));
    }

    [Theory]
    [InlineData("legacy")]
    [InlineData("missing")]
    [InlineData("unknown")]
    [InlineData("sampleCount")]
    [InlineData("samplePattern")]
    [InlineData("enabled")]
    public void 拒绝旧版及不完整或未知快门字段且不改动源文件(string field)
    {
        using TemporaryDirectory directory = new();
        ProjectStore.Save(Project.Create("快门"), directory.Path);
        string path = Path.Combine(directory.Path, ProjectJson.ProjectFileName);
        var root = JsonNode.Parse(File.ReadAllText(path))!;
        var composition = root["composition"]!.AsObject();
        if (field == "legacy") root["schemaVersion"] = 38;
        if (field is "missing" or "legacy") composition.Remove("motionBlur");
        else composition["motionBlur"]![field] = field switch
        {
            "enabled" => null,
            "sampleCount" => 17,
            _ => "unknown",
        };
        string changed = root.ToJsonString();
        File.WriteAllText(path, changed);
        var loaded = ProjectStore.Load(directory.Path);
        Assert.False(loaded.Loaded);
        Assert.True(loaded.Report.HasErrors);
        Assert.Equal(changed, File.ReadAllText(path));
    }
}
