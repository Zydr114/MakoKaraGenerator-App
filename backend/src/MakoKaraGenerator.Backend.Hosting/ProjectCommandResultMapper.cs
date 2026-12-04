using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Hosting;

internal static class ProjectCommandResultMapper
{
    internal static ProjectEditResultDto ToEditResult(int index, string type, ProjectCommandResponse response) =>
        new(index, type,
            Changed: response.Changed,
            TimingResult: response.TimingResult,
            Feedback: response.Feedback,
            BranchResult: response.BranchResult,
            TokenResult: response.TokenResult,
            ImportResult: response.ImportResult,
            StyleResult: response.StyleResult,
            PresetApplicationResult: response.PresetApplicationResult,
            OrchestrationResult: response.OrchestrationResult,
            LayoutResult: response.LayoutResult,
            StructureResult: response.StructureResult,
            BasicLayoutResult: response.BasicLayoutResult,
            ClipResult: response.ClipResult,
            LeadInResult: response.LeadInResult,
            LineLocalTransformResult: response.LineLocalTransformResult,
            PropertiesResult: response.PropertiesResult,
            LeadInGenerationResult: response.LeadInGenerationResult,
            ClipMembersResult: response.ClipMembersResult,
            RubyResult: response.RubyResult);
}
