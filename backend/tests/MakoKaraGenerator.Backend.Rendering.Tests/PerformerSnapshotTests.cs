using System.Collections.Immutable;
using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.StyleExpressions;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Rendering.Tests;

public sealed class PerformerSnapshotTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void WorkerRestoresDefinitionAndResolvesTokenColors(bool package)
    {
        var snapshot = Fixture(package);
        var expression = StyleExpression.Parse("performer.color ?? #FFF", StyleExpressionResultKind.Color);
        var branch = snapshot.Lyrics.PrimaryBranch!;
        var line = branch.Lines[0];
        var token = line.Tokens[0] with { PerformerIds = [], StyleOverride = null };
        line = line with { StyleOverride = null, Tokens = line.Tokens.SetItem(0, token) };
        snapshot = snapshot with
        {
            Performers = [PerformerDefinition.Create("solo", "Solo", RgbaColor.Black)],
            Lyrics = snapshot.Lyrics.ReplaceBranch(branch with
            {
                PerformerIds = ["solo"], Lines = branch.Lines.SetItem(0, line),
                StyleOverride = new() { UnsungFill = new FillSpecOverride { Material = new MaterialSpec.ColorExpression(expression) } },
            }),
        };
        byte[] bytes = Encode(package, snapshot);
        var restored = Decode(package, bytes);
        Assert.Equal(snapshot.Lyrics, restored.Lyrics);
        Assert.Equal(snapshot.Performers.ToArray(), restored.Performers.ToArray());
        var resolver = PresetSceneStyleProjection.Resolver(restored);
        Assert.True(resolver.RequiresProjection);
        Assert.Equal(RgbaColor.Black, resolver.ResolveLyrics(line.Id).Style.UnsungColor);
        Assert.Equal(RgbaColor.White, resolver.ResolveLyrics(line.Id, token.Id).Style.UnsungColor);
        Assert.Equal(bytes, Encode(package, restored));
    }

    [Theory]
    [InlineData(false, null, false, true)]
    [InlineData(false, false, true, null)]
    [InlineData(false, true, null, false)]
    [InlineData(true, null, false, true)]
    [InlineData(true, false, true, null)]
    [InlineData(true, true, null, false)]
    public void WorkerRoundTripPreservesAllThreeAssignmentStatesAtEachLevel(bool package, bool? branchAssigned,
        bool? lineAssigned, bool? tokenAssigned)
    {
        var snapshot = Fixture(package);
        var branch = snapshot.Lyrics.PrimaryBranch!;
        var line = branch.Lines[0];
        var token = line.Tokens[0] with { PerformerIds = Assignment(tokenAssigned) };
        line = line with { PerformerIds = Assignment(lineAssigned), Tokens = line.Tokens.SetItem(0, token) };
        snapshot = snapshot with
        {
            Performers = [PerformerDefinition.Create("p1", "First", RgbaColor.Black)],
            Lyrics = snapshot.Lyrics.ReplaceBranch(branch with
            {
                PerformerIds = Assignment(branchAssigned),
                Lines = branch.Lines.SetItem(0, line),
            }),
        };

        byte[] bytes = Encode(package, snapshot);
        var restored = Decode(package, bytes);
        var restoredBranch = restored.Lyrics.PrimaryBranch!;
        var restoredLine = restoredBranch.Lines[0];

        Assert.Equal(Assignment(branchAssigned)?.ToArray(), restoredBranch.PerformerIds?.ToArray());
        Assert.Equal(Assignment(lineAssigned)?.ToArray(), restoredLine.PerformerIds?.ToArray());
        Assert.Equal(Assignment(tokenAssigned)?.ToArray(), restoredLine.Tokens[0].PerformerIds?.ToArray());
        Assert.Equal(bytes, Encode(package, restored));
    }

    public enum InvalidStyle { NullableColorExpression, StaticColorWithExpression, StaticStopsWithExpression }

    [Theory]
    [InlineData(false, InvalidStyle.NullableColorExpression)]
    [InlineData(false, InvalidStyle.StaticColorWithExpression)]
    [InlineData(false, InvalidStyle.StaticStopsWithExpression)]
    [InlineData(true, InvalidStyle.NullableColorExpression)]
    [InlineData(true, InvalidStyle.StaticColorWithExpression)]
    [InlineData(true, InvalidStyle.StaticStopsWithExpression)]
    public void WorkerDecodeRejectsInvalidOrConflictingExpressionFields(bool package, InvalidStyle invalidStyle)
    {
        var snapshot = Fixture(package);
        var branch = snapshot.Lyrics.PrimaryBranch!;
        var color = StyleExpression.Parse("performer.color ?? #FFFFFF", StyleExpressionResultKind.Color);
        var stops = StyleExpression.Parse("hardStops(performer.colors ?? [#FFFFFF])", StyleExpressionResultKind.Stops);
        snapshot = snapshot with
        {
            Lyrics = snapshot.Lyrics.ReplaceBranch(branch with
            {
                StyleOverride = new()
                {
                    UnsungFill = new FillSpecOverride { Material = new MaterialSpec.ColorExpression(color) },
                    SungFill = new FillSpecOverride { Material = new MaterialSpec.Gradient(new() { StopsExpression = stops }) },
                },
            }),
        };
        byte[] bytes = Encode(package, snapshot);
        Assert.Equal(snapshot.Lyrics, Decode(package, bytes).Lyrics);
        var root = JsonNode.Parse(bytes)!;
        var style = root["snapshot"]!["lyrics"]!["branches"]![0]!["styleOverride"]!;
        var unsung = style["unsung"]!["fill"]!["value"]!["material"]!["value"]!;
        var sung = style["sung"]!["fill"]!["value"]!["material"]!["value"]!;

        switch (invalidStyle)
        {
            case InvalidStyle.NullableColorExpression:
                unsung["expression"]!["source"] = "performer.color";
                break;
            case InvalidStyle.StaticColorWithExpression:
                unsung["color"] = JsonNode.Parse("""{"red":0,"green":0,"blue":0,"alpha":255}""");
                break;
            case InvalidStyle.StaticStopsWithExpression:
                sung["value"]!["stops"] = JsonNode.Parse("""
                    [
                      {"offset":0,"color":{"red":0,"green":0,"blue":0,"alpha":255}},
                      {"offset":1,"color":{"red":255,"green":255,"blue":255,"alpha":255}}
                    ]
                    """);
                break;
        }

        var error = Assert.Throws<SnapshotContractException>(() => Decode(package, Encoding.UTF8.GetBytes(root.ToJsonString())));
        Assert.Equal("SnapshotInvalid", error.Code);
    }

    private static ImmutableArray<string>? Assignment(bool? assigned) => assigned switch
    {
        true => ImmutableArray.Create("p1"),
        false => ImmutableArray<string>.Empty,
        null => null,
    };

    private static ProjectSnapshot Fixture(bool package) =>
        package ? PackageSnapshotContractFixture.Create() : StaticSnapshotFixture.Create();

    private static byte[] Encode(bool package, ProjectSnapshot snapshot) =>
        package ? PackageProjectSnapshotCodec.Encode(snapshot) : StaticProjectSnapshotCodec.Encode(snapshot);

    private static ProjectSnapshot Decode(bool package, byte[] bytes) =>
        package ? PackageProjectSnapshotCodec.Decode(bytes) : StaticProjectSnapshotCodec.Decode(bytes);
}
