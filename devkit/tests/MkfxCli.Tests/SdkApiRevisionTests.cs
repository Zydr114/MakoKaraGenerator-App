using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.MkfxCli.Tests;

public sealed class SdkApiRevisionTests
{
    [Theory]
    [InlineData("double Phase(BeatClock clock) => clock.Phase(0);", "BeatClock")]
    [InlineData("SectionMap<int> Map(SectionMap<int> map) => map;", "SectionMap<T>")]
    [InlineData("LineAnimationWindow Window() => default;", "LineAnimationWindow")]
    [InlineData("double Pulse(PerformanceSample p) => SingingEnvelope.Pulse(p);", "SingingEnvelope")]
    [InlineData("string? Text(TextGeometryIndex index, TextClusterTarget t) => index.GetClusterText(t);", "TextGeometryIndex.GetClusterText")]
    [InlineData("SweepIndex Index(VisualFrame frame) => frame.Sweep;", "VisualFrame.Sweep")]
    [InlineData("bool Has(VisualFrame frame, TextClusterTarget t) => frame.TryGetDrawnOutline(t, out _);", "VisualFrame.TryGetDrawnOutline")]
    [InlineData("double Project(SweepField field, Rect2 bounds) => field.ProjectTo(bounds);", "SweepField.ProjectTo")]
    [InlineData("string Permission() => CapabilityNames.ClusterFont;", "CapabilityNames.ClusterFont")]
    [InlineData("string Name() => nameof(VisualFrame.TryGetDrawnOutline);", "VisualFrame.TryGetDrawnOutline")]
    public void ResolvesTheActualSdkSymbol(string member, string expected)
    {
        var diagnostic = SdkApiRevision.FindMissingRequirement([new("src/a.cs", $$"""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            static class Example { public static {{member}} }
            """)], default);
        Assert.NotNull(diagnostic);
        Assert.Equal("src/a.cs", diagnostic.Path);
        Assert.Equal(3, diagnostic.Line);
        Assert.False(diagnostic.IsError);
        Assert.Contains(expected, diagnostic.Message);
        Assert.Contains(CapabilityNames.Api210R1, diagnostic.Message);
    }

    [Fact]
    public void IgnoresNamesInCommentsStringsDisabledBranchesAndPackageTypes()
    {
        Assert.Null(SdkApiRevision.FindMissingRequirement([new("src/legacy.cs", """
            using MakoKaraGenerator.Scripting.V2;
            // SectionMap<T> 和 TryGetDrawnOutline
            class BeatClock
            {
                public string Sweep => "SingingEnvelope";
                public int GetClusterText() => 0;
                public int Check(BeatClock other) => other.GetClusterText() + other.Sweep.Length;
            #if NEW_SDK
                public LineAnimationWindow Example() => default;
            #endif
            }
            """)], default));
    }

    [Fact]
    public void RevisionCoversThePublicAdditionsWithoutChangingTheBaseline()
    {
        static string[] Read(string file)
        {
            using var stream = typeof(SdkApiRevisionTests).Assembly.GetManifestResourceStream(file)!;
            using var reader = new StreamReader(stream);
            return reader.ReadToEnd().ReplaceLineEndings("\n").Split('\n', StringSplitOptions.RemoveEmptyEntries);
        }
        var original = Read("sdk-v2-public-surface.txt").ToHashSet(StringComparer.Ordinal);
        var expected = new HashSet<string>(StringComparer.Ordinal);
        string? owner = null;
        foreach (string line in Read("sdk-v2-public-surface.additions.txt").Skip(1))
        {
            if (line.StartsWith("type ", StringComparison.Ordinal))
            {
                var type = line.Split(" : ")[0].Split(' ')[^1].Replace("MakoKaraGenerator.Scripting.", "").Replace("V2.", "");
                owner = original.Contains(line) ? type : null;
                if (owner is null) expected.Add(type);
            }
            else if (owner is not null)
            {
                // R1 只给既有类型加入新名称的成员。后续若新增重载，需按签名区分。
                string name = line.Split('(', '{', '=')[0].TrimEnd().Split(' ')[^1];
                expected.Add(owner + "." + name);
            }
        }
        Assert.Equal(expected.Order(StringComparer.Ordinal), SdkApiRevision.R1.Order(StringComparer.Ordinal));
    }
}
