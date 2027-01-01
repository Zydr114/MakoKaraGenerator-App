using System.Diagnostics;
using System.Text.Json;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.MkfxCli.Tests;

public sealed class ApiTests
{
    [Theory]
    [InlineData("BeatClock.Phase", true)]
    [InlineData("TextGeometryIndex.GetClusterText", true)]
    [InlineData("Mesh.FragmentsPadded", false)]
    public async Task MinimumApiIsSeparateFromDrawingPermissions(string query, bool requiresRevision)
    {
        var (code, stdout) = await RunApi(query, "--exact", "--json");
        Assert.Equal(0, code);
        using var doc = JsonDocument.Parse(stdout);
        var item = Assert.Single(doc.RootElement.GetProperty("results").EnumerateArray());
        Assert.Equal(requiresRevision, item.TryGetProperty("apiRequirement", out var requirement));
        if (requiresRevision) Assert.Equal("sdk.api.2.10.r1", requirement.GetString());
        Assert.Empty(item.GetProperty("contract").GetProperty("requires").EnumerateArray());
    }

    [Fact]
    public async Task ReplacementLookupReportsTypesAndManifestWithoutProjectOrNetwork()
    {
        var (code, stdout) = await RunApi("RequestReplacement", "--json");
        Assert.Equal(0, code);
        using var doc = JsonDocument.Parse(stdout);
        var root = doc.RootElement;
        Assert.Equal("2.10.0", root.GetProperty("sdkVersion").GetString());
        Assert.Equal("exact", root.GetProperty("match").GetString());
        var hit = Assert.Single(root.GetProperty("results").EnumerateArray());
        Assert.Equal("TextOutput", hit.GetProperty("declaringType").GetString());
        Assert.Equal("public void TextOutput.RequestReplacement(TextTarget target)", hit.GetProperty("signature").GetString());
        Assert.Equal("void", hit.GetProperty("returnType").GetString());
        Assert.Contains("EvaluateVisuals", hit.GetProperty("summary").GetString());
        var parameter = Assert.Single(hit.GetProperty("parameters").EnumerateArray());
        Assert.Equal("target", parameter.GetProperty("name").GetString());
        Assert.Equal("MakoKaraGenerator.Scripting.V2.TextTarget", parameter.GetProperty("fullType").GetString());
        var contract = hit.GetProperty("contract");
        Assert.Contains("visuals.replacement", contract.GetProperty("requires").EnumerateArray().Select(x => x.GetString()));
        var output = contract.GetProperty("manifestExample").GetProperty("exports")[0].GetProperty("outputs")[0];
        Assert.Equal("VisualTransform", output.GetProperty("kind").GetString());
        Assert.Equal("line", output.GetProperty("target").GetString());
    }

    [Fact]
    public async Task UnknownMemberIsMachineReadableAndDoesNotFallBackWhenExact()
    {
        var (code, stdout) = await RunApi("RequestRepl", "--exact", "--json");
        Assert.Equal(1, code);
        using var doc = JsonDocument.Parse(stdout);
        Assert.False(doc.RootElement.GetProperty("ok").GetBoolean());
        Assert.Empty(doc.RootElement.GetProperty("results").EnumerateArray());
        Assert.Contains("未找到 “RequestRepl”", doc.RootElement.GetProperty("error").GetString());
    }

    [Fact]
    public void MetadataKeepsOverloadsDefaultValuesNestedTypesAndRefModifiers()
    {
        var index = new SdkApiIndex();
        Assert.Equal("substring", index.Search("requestrepl", false).Match);
        var mesh = index.Describe(Assert.Single(index.Search("mesh.fragmentspadded", true).Results));
        Assert.Equal("default(ImmutableArray<double>)", mesh.Parameters!.Last().DefaultValue);
        Assert.Equal("ImmutableArray<double>", mesh.Parameters!.Last().Type);
        Assert.NotNull(mesh.Remarks);
        var overloads = index.Search("VisualOutput.DrawMesh2D", true).Results.Select(index.Describe).ToList();
        Assert.Equal(2, overloads.Count);
        Assert.Contains(overloads, x => x.Signature.Contains("TextSurface surface", StringComparison.Ordinal));
        Assert.Contains(overloads, x => x.Signature.Contains("TextTarget? target = null", StringComparison.Ordinal));
        Assert.Contains(index.Search("TextTarget", true).Results, e => e.TypeName == "TextTarget.Cluster");
        var generic = index.Search("IPureKaraokeEffect<TPrepared>", true).Results.Select(index.Describe).ToList();
        Assert.Contains("Evaluate", Assert.Single(generic, e => e.Kind == "type").Summary);
        Assert.Contains(generic, e => e.Signature.Contains("in TextFrame frame", StringComparison.Ordinal));
        Assert.Empty(index.Search("FrameOutput", true).Results);
    }

    private static async Task<(int Code, string Stdout)> RunApi(params string[] args)
    {
        var info = new ProcessStartInfo("dotnet")
        {
            RedirectStandardOutput = true,
            StandardOutputEncoding = System.Text.Encoding.UTF8,
            WorkingDirectory = Path.GetTempPath(),
            UseShellExecute = false,
        };
        info.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory, "mkfx.dll"));
        info.ArgumentList.Add("api");
        foreach (var arg in args) info.ArgumentList.Add(arg);
        using var process = Process.Start(info)!;
        string stdout = await process.StandardOutput.ReadToEndAsync();
        await process.WaitForExitAsync();
        return (process.ExitCode, stdout);
    }
}
