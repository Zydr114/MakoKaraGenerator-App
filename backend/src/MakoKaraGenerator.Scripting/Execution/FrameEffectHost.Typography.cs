using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Loading;
using MakoKaraGenerator.Scripting.Projection;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed partial class FrameEffectHost
{
    // 必须先于任何 Declare / LayoutAt 与退场采样。只保留值，临时作者实例和输出句柄不进入快照。
    internal static ProjectSnapshot ConfigureTypography(ProjectSnapshot snapshot, ContentCatalog content,
        ImmutableArray<CompiledFrameEffect> definitions, ImmutableArray<ResolvedSourceSubscription> subscriptions,
        CancellationToken token)
    {
        ImmutableArray<TokenTypographyRule>.Builder? rules = null;
        HashSet<string>? lyrics = null;
        for (int i = 0; i < definitions.Length; i++)
        {
            var definition = definitions[i];
            if (definition.PackageDeclaration is not EffectControllerDefinition controller ||
                !controller.Outputs.Any(static output => output.Kind == "StyleModulation" && output.Target == "baseToken"
                    && output.Requires.Contains(CapabilityNames.TokenTypography, StringComparer.Ordinal))) continue;
            token.ThrowIfCancellationRequested();
            try
            {
                if (!definition.GrantedCapabilities.Contains(CapabilityNames.TokenTypography, StringComparer.Ordinal))
                    throw new EffectOutputException("UndeclaredCapability", "排版声明需要 token.typography。");
                definition.Parameters.ValidateResources(definition.Resources);
                var artifact = definition.Artifact!;
                using var module = ScriptModule.AcquireShared(artifact.ArtifactHash, artifact.PeImage.AsMemory(), artifact.PdbImage.AsMemory());
                var author = module.CreateInstance<ITokenTypographyEffect>(definition.EntryType!);
                lyrics ??= snapshot.Lyrics.AllLines.SelectMany(static line => line.Tokens)
                    .Select(static item => item.Id).ToHashSet(StringComparer.Ordinal);
                // 只按输出绑定授权，订阅整个工程不会扩大写入范围。排除前奏合成目标和字幕。
                var allowed = subscriptions[i].OutputScope.TokenIds;
                TypographyContext source = new([.. allowed.Where(id => lyrics.Contains(id.Value)).Select(content.GetToken)],
                    definition.Parameters, definition.Seed) { Fonts = definition.Resources };
                var output = new TypographyOutput(source);
                try
                {
                    author.ConfigureTypography(source, output);
                    var writes = output.Complete();
                    foreach (var (id, value) in writes)
                    {
                        token.ThrowIfCancellationRequested();
                        rules ??= ImmutableArray.CreateBuilder<TokenTypographyRule>();
                        if (rules.Count >= 200_000)
                            throw new EffectOutputException("TypographyBudgetExceeded", "排版声明总量超过二十万条。");
                        rules.Add(new(id, definition.Binding, value.FontFamilyName, value.FontSizePx, i));
                    }
                }
                finally { output.Invalidate(); }
                token.ThrowIfCancellationRequested();
            }
            catch (Exception error) when (error is not OperationCanceledException and not EffectFailureException)
            {
                throw Failure(definition, "ConfigureTypography", 0, error, RuntimeDiagnosticSnapshot.Empty);
            }
        }
        return rules is null ? snapshot : TokenTypographyProjection.Bind(snapshot, rules.ToImmutable());
    }
}
