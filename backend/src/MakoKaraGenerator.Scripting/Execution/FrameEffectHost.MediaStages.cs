using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed partial class FrameEffectHost
{
    // This is the actual visual call path. Factories retain admission; this helper
    // centralizes the immediate stage scope across constructor, author and publish failures.
    private static void EvaluatePureVisualStage(ActiveEffect active, IPureVisualEffect visual, long timeUs, OutputMode outputMode,
        ImmutableArray<ParticleView> alive, ParticleBirthWindow births,
        Func<ParticleIdentity, ImmutableArray<ParticleTrailSample>> readTrail, Action<long> reserveBytes,
        Func<FinalSceneGeometry> finalGeometry, Action<OverlayBatch> accept, VisualOutputBudget budget,
        Func<FinalSceneGeometry, GeometryHistory>? historyFactory, ReplacementGrants? grants,
        Action<ReplacementDraw>? acceptReplacement, ImmutableDictionary<TextClusterTarget, string> fonts,
        ImmutableDictionary<TextClusterTarget, GlyphFace> glyphs, CancellationToken token)
    {
        var pure = active.Pure!;
        MediaFeatures media = pure.MediaProjection?.CreateStage(token) ?? new(pure.Source.Media, pure.Source.CanvasSize, token: token);
        try
        {
            ParticleFrame? particles = null; VisualOutput? output = null;
            try
            {
                particles = new(active.Definition.Id, timeUs, alive, births, readTrail, token) { ClusterFonts = fonts, GlyphFaces = glyphs };
                output = new(active.Definition.Id, pure.Source.GrantedCapabilities,
                    pure.Prepared.VisualOutputs, active.Definition.Resources, budget, reserveBytes, token);
                pure.Source.Indexes.SetQueryCancellation(token);
                var scene = finalGeometry();
                output.History = historyFactory?.Invoke(scene);
                if (output.History is not null)
                    output.AcceptsAfterimages = id => active.Definition.PackageDeclaration!.Outputs.Any(item =>
                        item.Id == id.Value && item.Kind == "Overlay" && item.Target == "canvas"
                        && item.Requires.Contains(CapabilityNames.VisualsAfterimages, StringComparer.Ordinal));
                VisualFrame frame = new(pure.Source, timeUs, active.Definition.Binding, outputMode, scene, particles, media)
                    { History = output.History, Grants = grants };
                output.Grants = grants;
                output.Scope = frame.FinalGeometry;
                if (pure.Source.HasCapability(CapabilityNames.SweepMask) || pure.Source.HasCapability(CapabilityNames.VisualsAttachment))
                {
                    output.AttachmentGeometry = particles.Geometry(in frame);
                    output.AcceptsAttachment = (id, capability) => active.Definition.PackageDeclaration!.Outputs.Any(item =>
                        item.Id == id.Value && item.Kind == "Overlay" && item.Target == "canvas"
                        && item.Requires.Contains(capability, StringComparer.Ordinal));
                }
                using (MeasureAuthor(active, "EvaluateVisuals")) visual.EvaluateVisuals(in frame, pure.Prepared, output);
                token.ThrowIfCancellationRequested();
                foreach (var original in output.Complete()) accept(original);
                if (acceptReplacement is not null)
                    foreach (var replacement in output.ReplacementDraws) acceptReplacement(replacement);
            }
            finally
            {
                output?.History?.Invalidate();
                try { output?.Invalidate(); }
                finally { particles?.Invalidate(); }
            }
        }
        finally { media.Invalidate(); }
    }
}
