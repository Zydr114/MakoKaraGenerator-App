using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Core.Validation;

public static partial class ProjectValidator
{
    private static void ValidatePresentation(Project project, List<ProjectIssue> issues)
    {
        issues.AddRange(PresentationValidator.Validate(project).Issues);
        float fontSize = project.StyleOverride?.FontSizePx ?? LyricStyle.Default.FontSizePx;
        foreach (var node in project.LyricPresentation.Nodes)
            ValidateStyleOverride(node.StyleOverride, $"lyricPresentation.nodes.{node.Id}.styleOverride",
                false, node.StyleOverride?.FontSizePx ?? fontSize, issues);
        foreach (var program in project.LyricPresentation.Programs)
            foreach (var clip in program.Clips)
                ValidateStyleOverride(clip.StyleOverride, $"lyricPresentation.programs.{program.Id}.clips.{clip.Id}.styleOverride",
                    false, clip.StyleOverride?.FontSizePx ?? fontSize, issues);
    }
}
