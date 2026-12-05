using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Xml;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSession
{
    private static readonly JsonSerializerOptions LeadInIntentJson = CreateLeadInIntentJson();

    private static JsonSerializerOptions CreateLeadInIntentJson()
    {
        var options = CreateReadModelJson();
        options.Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping;
        return options;
    }

    private static bool IsLeadInCommand(ProjectCommandDto command) => command is SetProgramLeadInStyleCommandDto
        or CreateOrchestrationLeadInCommandDto or UpdateOrchestrationLeadInCommandDto or DeleteOrchestrationLeadInCommandDto;

    internal static BackendErrorResponse? CheckLeadInIntent(ProjectCommandDto command)
    {
        if (!IsLeadInCommand(command)) return null;
        if (!EditingCommandTypeMatches(command) || command.Target is not null || command.StartUs is not null
            || command.EndUs is not null || command.AnalysisJobId is not null)
            return LeadInInvalid("命令type、DTO或继承字段不匹配。");
        try
        {
            var style = command switch
            {
                SetProgramLeadInStyleCommandDto value => value.Style,
                CreateOrchestrationLeadInCommandDto value => value.StyleOverride,
                UpdateOrchestrationLeadInCommandDto value => value.StyleOverride,
                _ => null,
            };
            string? svg = style?.Shape?.SvgXml;
            if (svg is not null && Encoding.UTF8.GetByteCount(svg) > LeadInShapeSpec.MaximumSvgBytes)
                throw new ReadModelBudgetExceededException();
            // JSON escaping can expand SVG source beyond its separate UTF-8 limit.
            int maxBytes = style switch
            {
                { Shape.Kind: nameof(LeadInShapeKind.CustomSvg) } => 256 * 1024,
                not null => StyleEditingLimits.MaxIntentBytes,
                _ => 16 * 1024,
            };
            using var counter = new StyleIntentStream(maxBytes);
            JsonSerializer.Serialize(counter, command, LeadInIntentJson);
            _ = DetachLeadInCommand(command);
            if (svg is not null) ValidateSafeInlineSvgXml(svg);
            return null;
        }
        catch (Exception exception) when (exception is ReadModelBudgetExceededException or StyleCommandBudgetExceededException)
        {
            return LeadInEditingBudget();
        }
        catch (Exception exception) when (exception is JsonException or ArgumentException or InvalidOperationException)
        {
            return LeadInInvalid("前奏命令字段或内联SVG无效。");
        }
    }

    private static ProjectCommandDto DetachLeadInCommand(ProjectCommandDto command) =>
        JsonSerializer.Deserialize<ProjectCommandDto>(JsonSerializer.SerializeToUtf8Bytes(command, LeadInIntentJson), LeadInIntentJson)!;

    private static ProjectCommandDto CanonicalLeadInCommand(ProjectCommandDto command)
    {
        static string? Time(string? value) => TryParseMicroseconds(value, out long us) ? Us(us) : value;
        static LeadInStyleSpecDto? Style(LeadInStyleSpecDto? value) => value is null ? null : value with
        {
            Animation = value.Animation with
            {
                WaitingTimeUs = Time(value.Animation.WaitingTimeUs)!,
                TimeOffsetUs = Time(value.Animation.TimeOffsetUs)!,
            },
        };
        var detached = DetachLeadInCommand(command);
        return detached switch
        {
            SetProgramLeadInStyleCommandDto value => value with { Style = Style(value.Style) },
            CreateOrchestrationLeadInCommandDto value => value with { DurationUs = Time(value.DurationUs), StyleOverride = Style(value.StyleOverride) },
            UpdateOrchestrationLeadInCommandDto value => value with { DurationUs = Time(value.DurationUs), StyleOverride = Style(value.StyleOverride) },
            _ => detached,
        };
    }

    private bool TryPrepareLeadInCommand(Project before, ProjectCommandDto command, out Project after,
        out ProjectChangeSetDto? changes, out OrchestrationLeadInCommandResultDto? result, out BackendErrorResponse? error)
    {
        after = before; changes = null; result = null; error = null;
        if (!IsLeadInCommand(command)) return false;
        if ((error = CheckLeadInIntent(command)) is not null) return true;

        try
        {
            var tree = before.LyricPresentation.WithDefaultPrograms(before.Lyrics);
            Project input = ReferenceEquals(tree, before.LyricPresentation) ? before : before with { LyricPresentation = tree };
            (string? branchId, string? cueId) = command switch
            {
                SetProgramLeadInStyleCommandDto c => (c.BranchId, null),
                CreateOrchestrationLeadInCommandDto c => (c.BranchId, c.LeadInId),
                UpdateOrchestrationLeadInCommandDto c => (c.BranchId, c.LeadInId),
                DeleteOrchestrationLeadInCommandDto c => (c.BranchId, c.LeadInId),
                _ => (null, null),
            };
            bool validCueId = command switch
            {
                SetProgramLeadInStyleCommandDto => true,
                CreateOrchestrationLeadInCommandDto => IsStableId(cueId),
                _ => LeadInCueIdentity(cueId),
            };
            if (!IsStableId(branchId) || !validCueId)
            { error = LeadInInvalid("需要有效的来源及前奏身份。"); return true; }
            var program = tree.FindProgram(branchId!);
            if (program is null)
            { error = LeadInRejected("显示来源不存在。", "command.branchId", "SourceMissing"); return true; }

            bool accepted;
            ValidationReport report;
            if (command is SetProgramLeadInStyleCommandDto style)
            {
                accepted = LeadInEditor.TrySetProgramLeadInStyle(input, program.Id, CoreLeadInStyle(style.Style!), out after, out report);
            }
            else
            {
                var existing = program.LeadIns.FirstOrDefault(cue => cue.Id == cueId);
                if (command is CreateOrchestrationLeadInCommandDto)
                {
                    if (tree.Programs.Any(p => p.LeadIns.Any(cue => cue.Id == cueId)))
                    { error = LeadInRejected("前奏身份已存在。", "command.leadInId", "IdentityConflict"); return true; }
                }
                else if (existing is null)
                { error = LeadInRejected("前奏不存在。", "command.leadInId", "TargetStale"); return true; }

                if (command is DeleteOrchestrationLeadInCommandDto)
                {
                    accepted = LeadInEditor.TryDeleteLeadIn(input, program.Id, cueId!, false, out after, out report);
                }
                else
                {
                    (string? name, string? target, string? duration, bool? enabled, LeadInStyleSpecDto? styleOverride) = command switch
                    {
                        CreateOrchestrationLeadInCommandDto c => (c.Name, c.TargetLineId, c.DurationUs, c.Enabled, c.StyleOverride),
                        UpdateOrchestrationLeadInCommandDto c => (c.Name, c.TargetLineId, c.DurationUs, c.Enabled, c.StyleOverride),
                        _ => (null, null, null, null, null),
                    };
                    if (!IsStableId(target) || !TryParseMicroseconds(duration, out long durationUs) || durationUs <= 0 || enabled is null)
                    { error = LeadInInvalid("需要有效目标、正整数微秒时长及enabled。"); return true; }
                    var branch = before.Lyrics.Branches.FirstOrDefault(b => b.Id == branchId);
                    if (branch is null || !branch.Lines.Any(line => line.Id == target))
                    { error = LeadInRejected("目标歌词行不存在。", "command.targetLineId", "TargetStale"); return true; }
                    var cue = new LyricLeadIn
                    {
                        Id = cueId!, Name = name, TargetLineId = target!, DurationUs = durationUs, Enabled = enabled.Value,
                        Origin = existing?.Origin ?? LeadInOrigin.Manual,
                        StyleOverride = styleOverride is null ? null : CoreLeadInStyle(styleOverride),
                    };
                    accepted = LeadInEditor.TrySetLeadIn(input, program.Id, cue, out after, out report);
                }
            }
            if (!accepted)
            { error = LeadInValidation(report); after = before; return true; }

            // Preserve the original reference and redo for a logically unchanged edit.
            if (ReferenceEquals(input, after)) after = before;
            bool changed = !ReferenceEquals(before, after);
            changes = changed ? new(["orchestration", "renderInputs"], [], [], [], true) : new([], [], [], [], false);
            result = new(command.Type["orchestration.".Length..], branchId, cueId, changed);
            string nextRevision = changed ? Us(checked(ProjectRevision + 1)) : RevisionText;
            _ = BuildOrchestration(after, nextRevision);
            ProjectCommandResponse upper = new(ProjectSessionId, RevisionText, nextRevision, changed, false, false, false,
                changed ? command.Type : Workspace.UndoName, changed ? null : Workspace.RedoName, changes,
                EventCursor: HostInstanceId + ":" + OwnerClientId + ":" + Us(long.MaxValue), LeadInResult: result);
            if (JsonSerializer.SerializeToUtf8Bytes(BackendOperationResult<ProjectCommandResponse>.Success(upper), ReadModelJson).Length > _branchReceiptMaxBytes)
                throw new ReadModelBudgetExceededException();
        }
        catch (ReadModelBudgetExceededException)
        { after = before; error = LeadInEditingBudget(); }
        catch (Exception exception) when (exception is JsonException or ArgumentException or InvalidOperationException)
        { after = before; error = LeadInInvalid("前奏命令字段无效。"); }
        return true;
    }

    private static void ValidateSafeInlineSvgXml(string svgXml)
    {
        XmlReaderSettings settings = new()
        {
            DtdProcessing = DtdProcessing.Prohibit,
            XmlResolver = null,
            ConformanceLevel = ConformanceLevel.Document,
            MaxCharactersInDocument = LeadInShapeSpec.MaximumSvgBytes,
            MaxCharactersFromEntities = 1,
        };
        try
        {
            using StringReader input = new(svgXml);
            using XmlReader reader = XmlReader.Create(input, settings);
            bool sawRoot = false;
            while (reader.Read())
            {
                if (reader.NodeType is XmlNodeType.ProcessingInstruction or XmlNodeType.DocumentType or XmlNodeType.EntityReference)
                    throw new JsonException("自定义 SVG 禁止包含 DTD、实体或处理指令。");
                if (reader.NodeType != XmlNodeType.Element) continue;
                if (reader.NamespaceURI.Length > 0 && !string.Equals(reader.NamespaceURI, "http://www.w3.org/2000/svg", StringComparison.Ordinal))
                    throw new JsonException("自定义 SVG 仅支持标准 SVG 命名空间。");
                if (!sawRoot)
                {
                    if (!string.Equals(reader.LocalName, "svg", StringComparison.Ordinal))
                        throw new JsonException("自定义 SVG 根元素必须为 <svg>。");
                    sawRoot = true;
                }
                else if (string.Equals(reader.LocalName, "svg", StringComparison.Ordinal))
                {
                    throw new JsonException("自定义 SVG 不支持嵌套 <svg>。");
                }
                if (reader.LocalName.Equals("script", StringComparison.OrdinalIgnoreCase)
                    || reader.LocalName.Equals("foreignObject", StringComparison.OrdinalIgnoreCase)
                    || reader.LocalName.Equals("image", StringComparison.OrdinalIgnoreCase)
                    || reader.LocalName.StartsWith("animate", StringComparison.OrdinalIgnoreCase)
                    || reader.LocalName.Equals("set", StringComparison.OrdinalIgnoreCase))
                    throw new JsonException("自定义 SVG 包含禁止的动态或外部元素。");
                if (reader.MoveToFirstAttribute())
                {
                    do
                    {
                        if (reader.LocalName.StartsWith("on", StringComparison.OrdinalIgnoreCase))
                            throw new JsonException("自定义 SVG 禁止包含事件属性。");
                        if (string.Equals(reader.LocalName, "href", StringComparison.Ordinal)
                            && !reader.Value.Trim().StartsWith('#'))
                            throw new JsonException("自定义 SVG 禁止外部或非锚点资源引用。");
                    } while (reader.MoveToNextAttribute());
                    reader.MoveToElement();
                }
            }
            if (!sawRoot) throw new JsonException("自定义 SVG 缺少根元素。");
        }
        catch (XmlException error) { throw new JsonException("自定义 SVG XML 无效。", error); }
    }

    private static BackendErrorResponse LeadInInvalid(string message) => new(BackendErrorCode.InvalidRequest, message, "command");
    private static BackendErrorResponse LeadInRejected(string message, string field, string failure) =>
        new(BackendErrorCode.CommandRejected, message, field, FailureCode: failure);
    private static BackendErrorResponse LeadInValidation(ValidationReport report) =>
        LeadInRejected("前奏未通过工程展示校验。", "command", report.Contains(DiagnosticCode.PresentationTimeConflict)
            ? "LeadInTimeConflict" : "PresentationInvalid");
}
