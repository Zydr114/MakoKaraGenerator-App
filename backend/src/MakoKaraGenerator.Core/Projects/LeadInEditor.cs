using MakoKaraGenerator.Core.Diagnostics;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>前奏制作的不可变编辑，结果统一校验，失败或无变化保留原引用。</summary>
public static class LeadInEditor
{
    /// <summary>设置程序默认前奏样式，并校验继承此样式的条目。</summary>
    public static bool TrySetProgramLeadInStyle(Project project, string programId, LeadInStyleSpec style,
        out Project result, out ValidationReport report)
    {
        var tree = project.LyricPresentation;
        var program = tree.Programs.FirstOrDefault(item => item.Id == programId);
        if (program is null) return Fail(project, "显示程序不存在。", out result, out report);
        return PresentationEditor.TrySetTree(project, tree with
        {
            Programs = tree.Programs.Replace(program, program with { LeadInStyle = style }),
        }, out result, out report);
    }

    /// <summary>保存一条前奏；实际手工修改会转为受保护的手工来源。</summary>
    public static bool TrySetLeadIn(Project project, string programId, LyricLeadIn cue, out Project result,
        out ValidationReport report, bool manualEdit = true)
    {
        var tree = project.LyricPresentation;
        int index = Array.FindIndex(tree.Programs.ToArray(), program => program.Id == programId);
        if (index < 0) return Fail(project, "显示程序不存在。", out result, out report);
        var program = tree.Programs[index];
        int cueIndex = Array.FindIndex(program.LeadIns.ToArray(), item => item.Id == cue.Id);
        if (cueIndex >= 0 && program.LeadIns[cueIndex] == cue)
            return PresentationEditor.TrySetTree(project, tree, out result, out report);
        if (manualEdit) cue = cue with { Origin = LeadInOrigin.Manual };
        var cues = cueIndex < 0 ? program.LeadIns.Add(cue) : program.LeadIns.SetItem(cueIndex, cue);
        return PresentationEditor.TrySetTree(project, tree with { Programs = tree.Programs.SetItem(index, program with { LeadIns = cues }) }, out result, out report);
    }

    /// <summary>明确删除前奏，按用户选择记录以后自动跳过。</summary>
    public static bool TryDeleteLeadIn(Project project, string programId, string cueId, bool excludeFromGeneration,
        out Project result, out ValidationReport report)
    {
        var tree = project.LyricPresentation;
        int index = Array.FindIndex(tree.Programs.ToArray(), program => program.Id == programId);
        if (index < 0) return Fail(project, "显示程序不存在。", out result, out report);
        var program = tree.Programs[index];
        var cue = program.LeadIns.FirstOrDefault(item => item.Id == cueId);
        if (cue is null) return Fail(project, "前奏不存在。", out result, out report);
        var settings = program.LeadInGeneration;
        if (excludeFromGeneration)
        {
            settings ??= new();
            if (!settings.ExcludedLineIds.Contains(cue.TargetLineId)) settings = settings with { ExcludedLineIds = settings.ExcludedLineIds.Add(cue.TargetLineId) };
        }
        return PresentationEditor.TrySetTree(project, tree with { Programs = tree.Programs.SetItem(index,
            program with { LeadIns = program.LeadIns.Remove(cue), LeadInGeneration = settings }) }, out result, out report);
    }

    private static bool Fail(Project project, string text, out Project result, out ValidationReport report)
    {
        result = project;
        report = ValidationReport.From([new ProjectIssue { Code = DiagnosticCode.InvalidDisplayProgram,
            Severity = IssueSeverity.Error, Message = text, Location = "project.lyricPresentation" }]);
        return false;
    }
}
