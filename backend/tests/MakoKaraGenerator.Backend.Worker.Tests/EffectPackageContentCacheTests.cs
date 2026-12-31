using System.Security.Cryptography;
using System.Text;
using MakoKaraGenerator.Backend.Worker;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Backend.Worker.Tests;

public sealed class EffectPackageContentCacheTests
{
    private static EffectPackageContents MakePackage(string id, int payloadBytes)
    {
        byte[] payload = new byte[payloadBytes];
        string sha256 = Convert.ToHexStringLower(SHA256.HashData(payload));
        byte[] manifest = Encoding.UTF8.GetBytes($$"""
            {
              "packageVersion": 3,
              "packageId": "{{id}}",
              "name": "{{id}}",
              "version": "1.0.0",
              "sdkVersion": "2.10.0",
              "shaderProfile": "skia-ganesh-3.119.4-v2",
              "requires": [],
              "lineExit": { "durationUs": 0 },
              "emitters": [],
              "parameters": [],
              "exports": [],
              "files": [
                { "path": "data.bin", "role": "asset", "sha256": "{{sha256}}" }
              ]
            }
            """);
        return EffectPackageContents.CreateSupported(
            manifest,
            [new KeyValuePair<string, ReadOnlyMemory<byte>>("data.bin", payload)]);
    }

    [Fact]
    public void PreviewCompilationOnlyReusesIdenticalVerifiedProviderAndPackageClosure()
    {
        ScriptCompilationIdentity identity = new("v1", "options", new('0', 64), new('1', 64), "engine", "rules");
        var input = ScriptCompilationInput.Create([new("src/Probe.cs", "class Probe {}")], ["Probe"], identity);
        ScriptCompilationResult Artifact(byte pe, byte pdb)
        {
            ScriptCompilationResult result = new(input.ArtifactHash, [pe], [pdb], []);
            return result with { Descriptor = ScriptArtifactDescriptor.Create(input, result) };
        }
        var provider = new FixedScriptArtifactProvider(identity, [Artifact(1, 2)]);
        ProjectEffects effects = new([MakePackage("preview", 1024)], []);
        var previous = new ProjectRuntimeInput.PreviewCompilation(provider, effects);
        var same = new FixedScriptArtifactProvider(identity, [Artifact(1, 2)]);
        Assert.Same(provider, previous.Select(new([MakePackage("preview", 1024)], []), same));
        Assert.Same(same, previous.Select(new([MakePackage("preview", 1025)], []), same));
        Assert.Same(same, previous.Select(new([], []), same));
        var failure = new ScriptFailedCompilation(input.ArtifactHash, identity, input.EntryTypes,
            [new("CS1234", "error", true, "src/Probe.cs", 1, 1)]);
        foreach (var different in new FixedScriptArtifactProvider[]
        {
            new(identity, [Artifact(3, 2)]),
            new(identity, [Artifact(1, 3)]),
            new(identity, [Artifact(1, 2) with { Diagnostics = [new("CS001", "warning", false, null, 0, 0)] }]),
            new(identity, [Artifact(1, 2)], new() { MaximumPeBytes = 1 }),
            new(identity, []),
            new(identity, [], failures: [failure]),
        })
            Assert.Same(different, previous.Select(effects, different));
    }

    [Fact]
    public void EnforcesByteBudgetWithLruEvictionAndSkipsOversizedPackages()
    {
        var pkgA = MakePackage("pkg-a", 1000);
        var pkgB = MakePackage("pkg-b", 1000);
        var pkgC = MakePackage("pkg-c", 1000);
        long sizeOne = EffectPackageContentCache.MeasureBytes(pkgA);

        // 预算刚好容纳 2 个包。
        var cache = new EffectPackageContentCache(sizeOne * 2);
        cache.Set((pkgA.PackageId, pkgA.Revision), pkgA);
        cache.Set((pkgB.PackageId, pkgB.Revision), pkgB);
        Assert.Equal(2, cache.Count);
        Assert.Equal(sizeOne * 2, cache.CurrentBytes);

        // 访问 pkgA 将其提升为最近使用，随后插入 pkgC 应淘汰最久未使用的 pkgB。
        Assert.True(cache.TryGet((pkgA.PackageId, pkgA.Revision), out var hitA));
        Assert.Same(pkgA, hitA);

        cache.Set((pkgC.PackageId, pkgC.Revision), pkgC);
        Assert.Equal(2, cache.Count);
        Assert.True(cache.CurrentBytes <= sizeOne * 2);
        Assert.True(cache.TryGet((pkgA.PackageId, pkgA.Revision), out _));
        Assert.True(cache.TryGet((pkgC.PackageId, pkgC.Revision), out _));
        Assert.False(cache.TryGet((pkgB.PackageId, pkgB.Revision), out _));

        // 超过总预算的单个巨型包直接跳过缓存，不清空已有热缓存。
        var oversized = MakePackage("pkg-huge", (int)(sizeOne * 3));
        cache.Set((oversized.PackageId, oversized.Revision), oversized);
        Assert.False(cache.TryGet((oversized.PackageId, oversized.Revision), out _));
        Assert.Equal(2, cache.Count);
        Assert.True(cache.TryGet((pkgA.PackageId, pkgA.Revision), out _));
        Assert.True(cache.TryGet((pkgC.PackageId, pkgC.Revision), out _));
    }
}
