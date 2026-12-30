"""Reviewed G20–G24 completion wire overlays. Fixtures do not prove Runtime behavior."""
import copy
from orchestration_properties_schema import int64_pattern, nullable, ref
from lead_in_style_schema import audit_dto, extend_lead_in_style_schemas


def obj(properties):
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


def extend_editing_completion_schemas(schemas, metadata, schema_for, variants, base_command):
    target_fields = {"kind": "String", "branchId": "String", "lineId": "String", "tokenId": "String", "nodeId": "String", "includeDescendants": "Boolean", "clipIds": "String[]"}
    target = metadata["PresetApplicationTargetDto"]
    if {p["name"]: p["type"] for p in target["properties"]} != target_fields or any(
            p["nullable"] != (p["name"] != "kind") or p["optional"] != (p["name"] != "kind")
            or p["defaultValue"] is not None for p in target["properties"]):
        raise ValueError("Unreviewed Node preset target CLR fields/types/nullability/defaults")
    stable = {"type": "string", "minLength": 1, "maxLength": 128, "pattern": r"\S"}
    ids = {"type": "array", "items": stable, "maxItems": 1000, "uniqueItems": True}
    time = {"type": "string", "pattern": r"^(?:[+]?" + int64_pattern()[1:-1] + r"|-0+)$", "x-int64-string": True}
    positive_time = {**time, "pattern": "^[+]?" + int64_pattern(True)[1:]}
    canonical_time = {"type": "string", "pattern": "^(?=0$|[1-9])" + int64_pattern()[1:], "x-int64-string": True,
                      "description": "canonical非负Int64字符串，不接受符号或前导零；Int64上限由服务验证。"}
    cue_identity = {**stable, "maxLength": 4096}

    def dto(name, properties, expected, mode="request", nullable_fields=(), optional_fields=(), write_null=()):
        if set(properties) != set(expected):
            raise ValueError("Unreviewed editing schema fields: " + name)
        audit_dto(metadata, name, expected, nullable_fields, optional_fields, write_null=write_null)
        component = schema_for(name, mode)["$ref"].split("/")[-1]
        schemas[component] = {**obj(copy.deepcopy(properties)), "x-clr-type": "MakoKaraGenerator.Backend.Contracts." + name}
        return ref(component)

    settings_fields = {"includeOpening": "Boolean", "includeLongGaps": "Boolean", "gapThresholdUs": "String",
                       "durationUs": "String", "excludedLineIds": "String[]"}
    settings_properties = {"includeOpening": {"type": "boolean"}, "includeLongGaps": {"type": "boolean"},
                           "gapThresholdUs": time, "durationUs": positive_time, "excludedLineIds": ids}
    settings = dto("LeadInGenerationSettingsDto", settings_properties, settings_fields)
    dto("LeadInGenerationSettingsDto", {**settings_properties, "gapThresholdUs": canonical_time,
        "durationUs": {**canonical_time, "pattern": "^(?=[1-9])" + int64_pattern()[1:]},
        "excludedLineIds": {"type": "array", "items": {"type": "string", "pattern": r"\S"}, "uniqueItems": True}},
        settings_fields, "response")
    dto("ProjectOrchestrationParagraphsDto", {
            "gapThresholdUs": {**canonical_time, "pattern": "^(?=[1-9])" + int64_pattern()[1:]},
            "leadUs": canonical_time},
        {"gapThresholdUs": "String", "leadUs": "String"}, "response")
    typography = copy.deepcopy(schemas["StyleTypographyDto"])
    typography.pop("x-clr-type", None)
    typography["additionalProperties"] = False
    typography["properties"]["fontFamilyName"] = nullable({"type": "string", "maxLength": 256})
    typography["properties"]["fallbackFamilyNames"].update(maxItems=32, items={"type": "string", "maxLength": 256})
    appearance_fields = {"typography": "StyleTypographyDto", "pending": "StyleAppearanceDto",
                         "elapsed": "StyleSungAppearanceDto", "opacity": "Single"}
    opacity = {"type": "number", "minimum": 0, "maximum": 1}
    dto("SceneTextAppearanceDto", {"typography": typography, "pending": ref("TemplateLibraryAppearanceInput"),
        "elapsed": ref("TemplateLibrarySungAppearanceInput"), "opacity": opacity}, appearance_fields)
    dto("SceneTextAppearanceDto", {"typography": ref("StyleTypographyDto"), "pending": ref("StyleAppearanceDto"),
        "elapsed": ref("StyleSungAppearanceDto"), "opacity": opacity}, appearance_fields, "response")
    for suffix in ("", "Input"):
        schemas["SceneTextAppearanceDto" + suffix]["description"] = "前奏独立外观：字形、待唱与已过两态外观及不透明度；写入材质接受静态solid/gradient。"
    extend_lead_in_style_schemas(schemas, dto)

    style = ref("LeadInStyleSpecDtoInput")
    cue_fields = {"branchId": stable, "leadInId": stable, "name": nullable({"type": "string"}), "targetLineId": stable,
                  "durationUs": positive_time, "enabled": {"type": "boolean"}, "styleOverride": nullable(style)}
    commands = [
        ("setLayoutKind", "SetOrchestrationLayoutKindCommandDto", {"containerId": stable, "kind": {"type": "string", "enum": ["Auto", "SlotSequence"]},
            "slotIds": {**ids, "maxItems": 64}, "newSlotCount": {"type": "integer", "minimum": 0, "maximum": 64}}),
        ("setProgramLeadInStyle", "SetProgramLeadInStyleCommandDto", {"branchId": stable, "style": style}),
        ("createLeadIn", "CreateOrchestrationLeadInCommandDto", cue_fields),
        ("updateLeadIn", "UpdateOrchestrationLeadInCommandDto", {**cue_fields, "leadInId": cue_identity}),
        ("deleteLeadIn", "DeleteOrchestrationLeadInCommandDto", {"branchId": stable, "leadInId": cue_identity}),
        ("setLeadInGeneration", "SetLeadInGenerationCommandDto", {"branchId": stable, "settings": nullable(settings)}),
        ("previewLeadInGeneration", "PreviewLeadInGenerationCommandDto", {"branchId": stable, "settings": settings}),
        ("applyLeadInGeneration", "ApplyLeadInGenerationCommandDto", {"branchId": stable, "settings": settings, "selectedLineIds": ids}),
        ("deleteLeadInAndExclude", "DeleteLeadInAndExcludeCommandDto", {"branchId": stable, "leadInId": cue_identity}),
    ]
    for operation, clr, fields in commands:
        field_types = {"newSlotCount": "Int32", "slotIds": "String[]", "selectedLineIds": "String[]",
                       "enabled": "Boolean", "style": "LeadInStyleSpecDto", "styleOverride": "LeadInStyleSpecDto",
                       "settings": "LeadInGenerationSettingsDto"}
        business_types = {field: field_types.get(field, "String") for field in fields}
        inherited = [p for p in metadata[clr]["properties"] if p["declaringType"] != clr]
        if {p["name"] for p in inherited} != set(base_command["properties"]):
            raise ValueError("Unreviewed inherited editing command fields: " + clr)
        audit_dto(metadata, clr, business_types, nullable_fields=fields,
                  optional_fields=("styleOverride",) if "styleOverride" in fields else (), base="ProjectCommandDto",
                  write_null=("styleOverride",) if "styleOverride" in fields else ())
        component = schema_for(clr, "request")["$ref"].split("/")[-1]
        schemas[component] = command = {**obj({"type": {"type": "string", "const": "orchestration." + operation}, **copy.deepcopy(fields)}),
            "x-clr-type": "MakoKaraGenerator.Backend.Contracts." + clr,
            "x-capability": "project-sessions.commands.orchestration." + operation}
        read_limits = {"maxReadBytes": 1048576, "maxReadItems": 20000,
                       "receipt": "完整回执提交前按实际配置验证，默认64KiB。"}
        if operation in ("setProgramLeadInStyle", "createLeadIn", "updateLeadIn"):
            command["x-completion-limits"] = {**read_limits, "maxIntentBytes": 65536,
                "maxCustomSvgIntentBytes": 262144, "maxSvgUtf8Bytes": 65536}
            command["description"] = "完整样式的命令意图限64KiB，CustomSvg样式限256KiB，SVG源码独立限64KiB UTF-8。"
            if "styleOverride" in fields:
                command["x-completion-limits"]["maxIntentBytesWithoutStyle"] = 16384
                command["description"] += " styleOverride必填；null继承程序样式且命令意图限16KiB，对象整体覆写。"
        elif operation == "deleteLeadIn":
            command["x-completion-limits"] = {**read_limits, "maxIntentBytes": 16384}
        else:
            command["x-completion-limits"] = {**read_limits, "maxIntentBytes": 16384 if operation == "setLayoutKind" else 65536,
                "maxNodes": 2000, "maxDepth": 64, "maxInputItems": 20000, "maxInputCharacters": 1048576}
            if operation in ("previewLeadInGeneration", "applyLeadInGeneration"):
                command["x-completion-limits"]["maxAnalyzedLines"] = 1000
        if operation == "setLayoutKind":
            command["oneOf"] = [{"properties": {"kind": {"const": "Auto"}, "slotIds": {"maxItems": 0}, "newSlotCount": {"const": 0}}},
                {"properties": {"kind": {"const": "SlotSequence"}}, "anyOf": [
                    {"properties": {"slotIds": {"minItems": 1}}}, {"properties": {"newSlotCount": {"minimum": 1}}}]}]
            command["description"] = "保留旧节点；Auto清布局slot引用，SlotSequence要求slotIds数量+newSlotCount为1..64，现有slot须唯一直属纯节点。跨字段总数由服务校验。"
        variants.append(ref(component))
    schemas["OrchestrationPropertiesCommandResultDto"]["properties"]["operation"]["enum"].append("setLayoutKind")
    schemas["ProjectCommandResponse"]["properties"]["propertiesResult"]["description"] = "G21布局/属性命令的真实反馈；canonical值用精确修订读模型读取。"
    schemas["ProjectCommandResponse"]["properties"]["leadInResult"]["description"] = "程序前奏样式、单条前奏与删除并排除操作的反馈。"
    lead_in_result = schemas["OrchestrationLeadInCommandResultDto"]
    audit_dto(metadata, "OrchestrationLeadInCommandResultDto",
              {"operation": "String", "branchId": "String", "leadInId": "String", "changed": "Boolean"},
              nullable_fields=("branchId", "leadInId"))
    lead_in_result["properties"]["operation"]["enum"] = [
        "setProgramLeadInStyle", "createLeadIn", "updateLeadIn", "deleteLeadIn", "deleteLeadInAndExclude"]
    lead_in_result["required"].append("branchId")
    lead_in_result.update({
        "if": {"properties": {"operation": {"const": "setProgramLeadInStyle"}}},
        "then": {"not": {"required": ["leadInId"]}},
        "else": {"required": ["leadInId"]},
    })
    audit_dto(metadata, "ProjectOrchestrationLeadInDto",
              {"id": "String", "name": "String", "enabled": "Boolean", "targetLineId": "String", "durationUs": "String",
               "origin": "String", "startUs": "String", "endUs": "String", "styleOverride": "LeadInStyleSpecDto"},
              nullable_fields=("name", "startUs", "endUs", "styleOverride"), optional_fields=("styleOverride",), write_null=("styleOverride",))
    cue = schemas["ProjectOrchestrationLeadInDto"]
    cue["properties"]["styleOverride"] = nullable(ref("LeadInStyleSpecDto"))
    cue["properties"]["origin"]["enum"] = ["Manual", "Generated"]
    cue["properties"].update(durationUs=schemas["LeadInGenerationSettingsDto"]["properties"]["durationUs"],
                             startUs=canonical_time, endUs=canonical_time)
    cue["dependentRequired"] = {"startUs": ["endUs"], "endUs": ["startUs"]}
    cue["required"].append("styleOverride")
    audit_dto(metadata, "ProjectOrchestrationNodeDto",
              {"id": "String", "name": "String", "parentId": "String", "placement": "ProjectOrchestrationPlacementDto",
               "referenceRect": "ProjectOrchestrationReferenceRectDto", "layout": "ProjectOrchestrationLayoutDto",
               "textBlock": "SceneTextBlockDto", "textBlockRange": "TextBlockRangeDto", "textBlockBaseStyle": "CanonicalStyleDto",
               "newTextBlockPresetStyles": "TextBlockPresetStylesDto"},
              nullable_fields=("name", "parentId", "layout", "textBlock", "textBlockRange", "textBlockBaseStyle", "newTextBlockPresetStyles"),
              optional_fields=("textBlock", "textBlockRange", "textBlockBaseStyle", "newTextBlockPresetStyles"))
    schemas["ProjectOrchestrationNodeDto"]["properties"]["newTextBlockPresetStyles"] = {
        **nullable(ref("TextBlockPresetStylesDto")), "description": "仅堆叠组可返回组内新建字幕的四套预设样式。省略或 null 时使用根级 textBlockPresetStyles。"}
    audit_dto(metadata, "ProjectOrchestrationProgramDto",
              {"id": "String", "branchId": "String", "rootContainerId": "String", "defaultContainerId": "String",
               "animationPolicy": "String", "recognizedLayoutPreset": "String", "clips": "ProjectOrchestrationClipDto[]",
               "leadIns": "ProjectOrchestrationLeadInDto[]", "leadInGeneration": "LeadInGenerationSettingsDto",
               "leadInStyle": "LeadInStyleSpecDto", "paragraphs": "ProjectOrchestrationParagraphsDto"},
              nullable_fields=("animationPolicy", "recognizedLayoutPreset", "clips", "leadIns", "leadInGeneration", "leadInStyle", "paragraphs"),
              optional_fields=("recognizedLayoutPreset", "clips", "leadIns", "leadInGeneration", "leadInStyle", "paragraphs"),
              write_null=("leadInGeneration", "leadInStyle", "paragraphs"))
    schemas["ProjectOrchestrationProgramDto"]["required"].append("leadIns")
    audit_dto(metadata, "LeadInGenerationCommandResultDto",
              {"operation": "String", "branchId": "String", "settings": "LeadInGenerationSettingsDto",
               "candidates": "LeadInGenerationCandidateDto[]", "diagnostics": "LeadInGenerationDiagnosticDto[]",
               "selectedLineIds": "String[]", "changed": "Boolean"}, nullable_fields=("settings",))
    result = schemas["LeadInGenerationCommandResultDto"]
    result["properties"]["operation"]["enum"] = ["setLeadInGeneration", "previewLeadInGeneration", "applyLeadInGeneration"]
    result["description"] = "清除生成设置时省略settings；预览与应用返回设置及分析结果。"
    result.update({
        "if": {"properties": {"operation": {"enum": ["previewLeadInGeneration", "applyLeadInGeneration"]}}},
        "then": {"required": ["settings"]},
    })
    candidate = schemas["LeadInGenerationCandidateDto"]["properties"]
    candidate["status"]["enum"] = ["New", "Update", "Remove", "Preserved", "Skipped"]
    candidate["reason"]["enum"] = ["None", "MissingLineTime", "UnknownPrecedingTime", "TooShort", "NotEligible", "ExistingManual", "Disabled", "Excluded", "TimingConflict"]
    schemas["LeadInGenerationAnchorDto"]["properties"]["timingStatus"]["enum"] = ["Missing", "Imported", "Estimated", "Edited", "Confirmed", "Invalid"]
    for component, fields in (("ProjectOrchestrationProgramDto", {"leadInGeneration": "LeadInGenerationSettingsDto", "leadInStyle": "LeadInStyleSpecDto",
                                                                  "paragraphs": "ProjectOrchestrationParagraphsDto"}),
            ("ProjectLinePresentationResponse", {"localTransform": "ProjectLineLocalTransformDto"})):
        for field, typ in fields.items():
            schemas[component]["properties"][field] = nullable(ref(typ))
            if field not in schemas[component]["required"]:
                schemas[component]["required"].append(field)
    schemas["ProjectLinePresentationQuery"] = obj({"expectedRevision": {"type": "string", "pattern": int64_pattern(), "x-int64-string": True}, "branchId": stable, "lineId": stable})
    # byte[] uses System.Text.Json's base64 wire, not an array of byte numbers.
    measurement_fields = {"expectedRevision": "String", "mode": "String", "timeUs": "String", "width": "Int32",
                          "height": "Int32", "alphaMode": "String", "previewId": "String",
                          "expectedPreviewGeneration": "String", "candidateRevision": "String", "renderBackend": "String", "geometryOnly": "Boolean"}
    measurement_optional = ("previewId", "expectedPreviewGeneration", "candidateRevision", "renderBackend", "geometryOnly")
    measurement = dto("SceneMeasurementRequest", {"expectedRevision": canonical_time, "mode": {"type": "string", "enum": ["time", "layout"]},
        "timeUs": nullable(canonical_time), "width": {"type": "integer", "minimum": 1, "maximum": 1280},
        "height": {"type": "integer", "minimum": 1, "maximum": 720}, "alphaMode": {"type": "string", "enum": ["opaque", "transparent"]},
        "previewId": {"type": "string", "minLength": 1, "maxLength": 256, "pattern": r"\S"},
        "expectedPreviewGeneration": canonical_time,
        "candidateRevision": {"type": "string", "minLength": 1, "maxLength": 256, "pattern": r"\S"},
        "geometryOnly": {"type": "boolean", "default": False, "description": "仅已提交工程的时间测量可为 true。返回画布几何，png 和 pngSha256 为 null。"},
        "renderBackend": nullable({"type": "string", "enum": ["cpu", "gpu"]})},
        measurement_fields, nullable_fields=("timeUs", *measurement_optional), optional_fields=measurement_optional)
    request_schema = schemas[measurement["$ref"].split("/")[-1]]
    candidate_fields = ["previewId", "expectedPreviewGeneration", "candidateRevision"]
    request_schema["required"] = [field for field in request_schema["required"] if field not in measurement_optional]
    request_schema["allOf"] = [{"oneOf": [
        {"not": {"anyOf": [{"required": [field]} for field in candidate_fields]}},
        {"required": candidate_fields}]},
        {"if": {"required": ["geometryOnly"], "properties": {"geometryOnly": {"const": True}}},
         "then": {"properties": {"mode": {"const": "time"}}, "not": {"required": ["previewId"]}}}]
    request_schema["description"] = "固定工程测量或固定编辑候选测量；候选三字段必须同时提供且均非null，不能混用owner/工程/generation/candidateRevision。基础expectedRevision仍须匹配当前工程；该请求只读，不创建预览或历史。"
    schemas[measurement["$ref"].split("/")[-1]]["oneOf"] = [
        {"properties": {"mode": {"const": "time"}, "timeUs": canonical_time}},
        {"properties": {"mode": {"const": "layout"}, "timeUs": {"type": "null"}}}]
    data = schemas["SceneMeasurementDataDto"]["properties"]
    data["png"] = {"type": "string", "contentEncoding": "base64", "contentMediaType": "image/png"}
    for field in ("sourceSha256", "sampleInputFingerprint", "pngSha256"):
        data[field] = {"type": "string", "pattern": "^[0-9a-f]{64}$"}
    pixels = {key: data[key] for key in ("png", "pngSha256")}
    result = schemas["SceneMeasurementDataDto"]
    for key, schema in pixels.items():
        data[key] = nullable(schema)
        if key not in result["required"]:
            result["required"].append(key)
    data["samplingProfile"]["enum"] = ["layout-reference-v1", "time-v1", "time-geometry-v1"]
    data["sourceProfile"]["enum"] = ["static-lyrics-scene-v1", "static-lyrics-scene-analysis-v1", "static-lyrics-scene-presets-v1",
                                         "package-lyrics-scene-v1", "package-lyrics-scene-presets-v1"]
    data["mode"]["enum"] = ["time", "layout"]
    data["alphaMode"]["enum"] = ["opaque", "transparent"]
    data["elements"]["maxItems"] = 4096
    data["timeUs"] = nullable(canonical_time)
    if "timeUs" not in schemas["SceneMeasurementDataDto"]["required"]:
        schemas["SceneMeasurementDataDto"]["required"].append("timeUs")
    schemas["SceneMeasurementDataDto"]["oneOf"] = [
        {"properties": {"mode": {"const": "time"}, "timeUs": canonical_time, "samplingProfile": {"const": "time-v1"}, **pixels}},
        {"properties": {"mode": {"const": "time"}, "timeUs": canonical_time, "samplingProfile": {"const": "time-geometry-v1"},
                        "png": {"type": "null"}, "pngSha256": {"type": "null"}}},
        {"properties": {"mode": {"const": "layout"}, "timeUs": {"type": "null"}, "samplingProfile": {"const": "layout-reference-v1"}, **pixels}}]
    element = schemas["SceneMeasurementElementDto"]
    element["properties"]["kind"]["enum"] = ["container", "slot", "line", "ruby"]
    element["properties"]["geometryStatus"]["enum"] = ["notVisible", "emptyReference", "measuredInk"]
    for field, typ in (("worldMatrix", "ProjectGeometryMatrixDto"), ("pivot", "ProjectGeometryPointDto"),
                       ("fixedReference", "ProjectGeometryReferenceDto"), ("editReference", "ProjectGeometryReferenceDto")):
        element["properties"][field] = nullable(ref(typ))
        if field not in element["required"]:
            element["required"].append(field)


def preset_target_union():
    """Known irrelevant nullable ctor slots remain accepted for all existing kinds."""
    stable = {"type": "string", "minLength": 1, "pattern": r"\S"}
    variants = []
    for kind, required in (("project", []), ("branch", ["branchId"]), ("line", ["branchId", "lineId"]),
                           ("token", ["branchId", "lineId", "tokenId"]), ("node", ["nodeId", "includeDescendants"])):
        props = {"kind": {"type": "string", "const": kind}, **{field: {"type": "null"} for field in ("branchId", "lineId", "tokenId", "nodeId", "includeDescendants")}}
        for field in required:
            props[field] = {"type": "boolean"} if field == "includeDescendants" else {**stable, **({"maxLength": 128} if field == "nodeId" else {})}
        variant = obj(props); variant["required"] = ["kind", *required]; variants.append(variant)
    return {"oneOf": variants, "x-clr-type": "MakoKaraGenerator.Backend.Contracts.PresetApplicationTargetDto",
            "description": "node须显式nodeId/includeDescendants；其他已知无关字段仅允许null以保留旧wire兼容。node仅应用完整静态模板，无effects/source/branchInputs。"}
