"""Reviewed wire shapes for performers, expression evaluation and workshop palettes."""

import copy
import re

from static_style_schema import audit, obj, ref

COMMANDS = (
    ("performers.add", "AddPerformerCommandDto", {"name": "String", "color": "StyleColorDto", "id": "String"}, ("id",)),
    ("performers.update", "UpdatePerformerCommandDto", {"performerId": "String", "name": "String", "color": "StyleColorDto"}, ("name", "color")),
    ("performers.reorder", "ReorderPerformersCommandDto", {"performerIds": "String[]"}, ()),
    ("performers.remove", "RemovePerformerCommandDto", {"performerId": "String"}, ()),
    ("lyrics.setPerformers", "SetLyricPerformersCommandDto", {"targets": "PerformerTargetDto[]", "mode": "String", "performerIds": "String[]"}, ("performerIds",)),
)
READ_CAPABILITY = "project-sessions.performers.read"
EVALUATE_CAPABILITY = "style-expressions.evaluate"
WORKSHOP_CAPABILITY = "template-preview.simulated-performers"
MAX_PERFORMERS = 64
MAX_SCENARIOS = 8
MAX_SCENARIO_COLORS = 16
MAX_SOURCE_LENGTH = 2048
MAX_EVALUATE_BYTES = 32768
MODES_WITH_IDS = ("set", "add", "remove", "toggle")
MODES_WITHOUT_IDS = ("inherit", "clear")
REVISION_QUERY = {"type": "string", "pattern": r"^[0-9]+$", "x-int64-string": True}
IDENTITY = {"type": "string", "minLength": 1, "maxLength": 128, "pattern": r"\S", "x-max-utf16-code-units": 128}


def nullable(value):
    return {"anyOf": [value, {"type": "null"}]}


def array(items, **limits):
    return {"type": "array", "items": items, **limits}


def extend_commands(schemas, metadata, variants):
    base_fields = {p["name"]: p["type"] for p in metadata["ProjectCommandDto"]["properties"]}
    base_optional = tuple(field for field in base_fields if field != "type")
    audit(metadata, "PerformerTargetDto", {"kind": "String", "branchId": "String", "lineId": "String", "tokenId": "String"},
          optional=("lineId", "tokenId"), nullable=("lineId", "tokenId"))
    schemas["PerformerTargetDtoInput"] = {"oneOf": [
        obj({"kind": {"type": "string", "const": kind},
             **{field: IDENTITY for field in ("branchId", *fields)}})
        for kind, fields in (("branch", ()), ("line", ("lineId",)), ("token", ("lineId", "tokenId")))
    ]}
    fields = {
        "name": {**IDENTITY, "maxLength": 64, "x-max-utf16-code-units": 64},
        "color": ref("StyleColorDtoInput"),
        "id": IDENTITY,
        "performerId": IDENTITY,
        "targets": array(ref("PerformerTargetDtoInput"), minItems=1, maxItems=1000, uniqueItems=True),
        "mode": {"type": "string", "enum": [*MODES_WITHOUT_IDS, *MODES_WITH_IDS]},
        "performerIds": array(IDENTITY, maxItems=MAX_PERFORMERS),
    }
    for command, name, shape, optional in COMMANDS:
        audited = audit(metadata, name, {**base_fields, **shape}, base="ProjectCommandDto",
                        optional=(*base_optional, *optional), nullable=(*base_optional, *optional))
        assert audited["strict"], f"Unreviewed performer command strictness: {name}"
        properties = {"type": {"type": "string", "const": command},
                      **{field: copy.deepcopy(fields[field]) for field in shape}}
        schema = obj(properties, ["type", *(field for field in shape if field not in optional)])
        schema["x-clr-type"] = "MakoKaraGenerator.Backend.Contracts." + name
        if command == "performers.update":
            schema["anyOf"] = [{"required": ["name"]}, {"required": ["color"]}]
        elif command == "performers.reorder":
            properties["performerIds"]["uniqueItems"] = True
        elif command == "lyrics.setPerformers":
            properties["performerIds"]["minItems"] = 1
            schema["if"] = {"properties": {"mode": {"enum": list(MODES_WITH_IDS)}}}
            schema["then"] = {"required": ["performerIds"]}
            schema["else"] = {"not": {"required": ["performerIds"]}}
        schemas[name + "Input"] = schema
        variants.append(ref(name + "Input"))


def extend_models(schemas, metadata):
    schemas["ProjectPerformersQuery"] = obj({"expectedRevision": REVISION_QUERY})
    audit(metadata, "PerformerDto", {"id": "String", "name": "String", "color": "StyleColorDto"})
    audit(metadata, "PerformersReadModelDto", {"revision": "Int64", "performers": "PerformerDto[]"})
    table = schemas["PerformersReadModelDto"]["properties"]
    table["revision"].update(minimum=0, description="工程修订的 JSON Int64 number；请求的 expectedRevision 仍用十进制字符串。")
    table["performers"]["description"] = "当前修订的有序演唱者表。"
    schemas["ProjectSessionSummaryResponse"]["properties"]["performerCount"]["minimum"] = 0
    for component in ("ProjectLyricBranchDto", "ProjectLyricLineDto", "ProjectLyricTokenDto"):
        prop = next(p for p in metadata[component]["properties"] if p["name"] == "performerIds")
        assert prop["type"] == "String[]" and prop["nullable"] and prop["optional"] and prop["omitNull"], component
        schemas[component]["properties"]["performerIds"]["description"] = (
            "省略表示继承；空数组显式无演唱者；非空保留原始标注顺序和已移除身份。")

    resolved = schemas["ProjectResolvedStyleResponse"]
    resolved["properties"]["definition"]["description"] = "保留全部表达式的有效定义，用于编辑和另存模板。"
    resolved["properties"]["evaluationDiagnostics"]["description"] = "当前目标上下文逐属性的求值错误。无错误时返回空数组，错误槽在 style 中使用静态回退值。"
    resolved["required"].append("effectivePerformers")
    resolved["properties"]["effectivePerformers"]["description"] = "当前上下文中按标注顺序解析出的有效演唱者，未知身份已过滤，可为空。"
    resolved["properties"]["hasExpressions"]["description"] = "静态层级的最终合并样式含表达式时为 true；返回 style 已按有效演唱者求值。"

    audit(metadata, "StyleExpressionEvaluateRequestDto", {"source": "String", "expectedResult": "String", "scenarios": "StyleColorDto[][]"},
          optional=("scenarios",), nullable=("scenarios",))
    audit(metadata, "StyleExpressionEvaluateResponseDto", {"valid": "Boolean", "usesPerformer": "Boolean",
          "diagnostics": "StyleExpressionDiagnosticDto[]", "results": "StyleExpressionScenarioResultDto[]"})
    audit(metadata, "StyleExpressionDiagnosticDto", {"code": "String", "message": "String", "offset": "Int32", "length": "Int32"})
    audit(metadata, "StyleExpressionScenarioResultDto", {"valid": "Boolean", "color": "StyleColorDto", "stops": "StyleGradientStopDto[]",
          "foldedToSolid": "Boolean", "diagnostics": "StyleExpressionDiagnosticDto[]"}, nullable=("color", "stops"))
    # The CLR type ends in RequestDto, so the reflected request component has an Input suffix.
    request = schemas["StyleExpressionEvaluateRequestDtoInput"]["properties"]
    request["source"].update(maxLength=MAX_SOURCE_LENGTH, **{"x-max-utf16-code-units": MAX_SOURCE_LENGTH})
    request["expectedResult"]["enum"] = ["color", "stops"]
    request["scenarios"] = {
        **nullable(array(array(ref("StyleColorDtoInput"), maxItems=MAX_SCENARIO_COLORS), maxItems=MAX_SCENARIOS)),
        "description": "每组按演唱者顺序提供颜色。省略或 null 使用无／单／双／三人情境；[] 表示不求值任何情境。",
    }
    response = schemas["StyleExpressionEvaluateResponseDto"]
    response["properties"]["results"]["maxItems"] = MAX_SCENARIOS
    response["description"] = "根 diagnostics 是源码诊断，解析失败时 results 为空。否则 results 与情境一一对应；任一情境求值失败时 valid=false。"
    diagnostic = schemas["StyleExpressionDiagnosticDto"]["properties"]
    for field in ("offset", "length"):
        diagnostic[field]["minimum"] = 0
        diagnostic[field]["description"] = "以 UTF-16 code units 计。"
    schemas["StyleExpressionScenarioResultDto"]["description"] = (
        "color 结果只返回颜色；stops 结果返回色标，若折叠为纯色则额外返回 color。失败时省略 color/stops。")

    audit(metadata, "WorkshopSimulatedPerformersDto", {"mode": "String", "colors": "StyleColorDto[]"},
          optional=("colors",), nullable=("colors",))
    simulated = schemas["WorkshopSimulatedPerformersDtoInput"]
    palettes = {"none": (0, 0), "solo": (1, 1), "duet": (2, 2), "trio": (3, 3), "custom": (1, MAX_SCENARIO_COLORS)}
    simulated["properties"]["mode"]["enum"] = list(palettes)
    simulated["allOf"] = [
        {"if": {"properties": {"mode": {"const": mode}}}, "then": {"properties": {"colors": nullable(
            array(ref("StyleColorDtoInput"), minItems=minimum, maxItems=maximum))}}}
        for mode, (minimum, maximum) in palettes.items()
    ]
    simulated["description"] = "colors 省略或为 null 时使用预设颜色；custom 默认使用三人配色。显式颜色列表的长度须匹配模式。"
    preview = schemas["TemplatePreviewSessionRequest"]
    preview.setdefault("allOf", []).append({
        "if": {"properties": {"sampleId": {"const": "default-v1"}}},
        "then": {"properties": {"simulatedPerformers": nullable(
            {"allOf": [ref("WorkshopSimulatedPerformersDtoInput"), {"properties": {"mode": {"const": "none"}}}]})}},
    })
    preview["description"] += " 模拟演唱者用于工坊样本；default-v1 仅支持无演唱者。"
    gpu_template = schemas["GpuPreviewTemplateSourceDtoInput"]
    gpu_template["description"] = "连续预览的工坊模板来源，与 PNG 试样共用模拟演唱者配色与顺序。"

    schemas["TemplateVersionMismatchError"] = {
        "allOf": [ref("BackendErrorResponse"), {
            "properties": {"code": {"const": "commandRejected"}, "field": {"const": "schemaVersion"},
                           "failureCode": {"const": "TemplateVersionMismatch"}},
            "required": ["field", "failureCode"],
        }],
        "description": "模板归档的 schemaVersion 不受支持；message 包含实际版本与预期版本。",
    }


def configure(operation, item):
    if item["operationId"] == "projectPerformers":
        operation["parameters"].append({"name": "expectedRevision", "in": "query", "required": True,
                                        "schema": REVISION_QUERY})
        operation["x-query-schema"] = ref("ProjectPerformersQuery")
        operation["x-query-policy"] = {"allowUnknown": False, "allRequiredExactlyOnce": True}
        operation["x-read-model-limits"] = {"maxResponseBytes": 1048576, "maxItems": 20000}
        operation["x-capability"] = READ_CAPABILITY
        operation["description"] += " 精确读取当前修订。缺失、重复、额外参数或非法修订返回 400，修订不匹配返回 409。"
    elif item["operationId"] == "evaluateStyleExpression":
        operation["x-capability"] = EVALUATE_CAPABILITY
        operation["x-query-policy"] = {"allowUnknown": False}
        operation["x-max-request-bytes"] = MAX_EVALUATE_BYTES
        operation["description"] += " 语法、类型或求值失败通过 HTTP 200 的诊断返回。超出字节、源码或情境预算返回 413。"
    elif item["operationId"] == "preflightTemplateImport":
        operation["x-failure-codes"] = {"TemplateVersionMismatch": {
            "status": 422, "schema": ref("TemplateVersionMismatchError")}}
        operation["description"] += " 模板归档版本不匹配返回 422，failureCode=TemplateVersionMismatch，field=schemaVersion。"
    if item["operationId"] in ("projectPerformers", "evaluateStyleExpression", "preflightTemplateImport"):
        statuses = {"projectPerformers": ("400", "409", "413"),
                    "evaluateStyleExpression": ("400", "413", "415"),
                    "preflightTemplateImport": ("422",)}
        for status in statuses[item["operationId"]]:
            operation["responses"][status] = copy.deepcopy(operation["responses"]["default"])
    if item["request"] in ("TemplatePreviewSessionRequest", "GpuPreviewStreamCreateRequest", "GpuPreviewStreamReplaceRequest"):
        operation["description"] += " 工坊模板来源支持 simulatedPerformers。"


def performer_expression_capabilities(server_source, command_union):
    command_prefix = "project-sessions.commands."
    expected_commands = {name for name, *_ in COMMANDS}
    actual_commands = {name for name in command_union["discriminator"]["mapping"]
                       if name.startswith("performers.") or name == "lyrics.setPerformers"}
    if expected_commands != actual_commands:
        raise ValueError(f"Performer command mapping mismatch: {expected_commands ^ actual_commands}")
    features = set(re.findall(r'"([A-Za-z0-9.-]+)"', server_source))
    expected_features = {READ_CAPABILITY, EVALUATE_CAPABILITY, WORKSHOP_CAPABILITY,
                         *(command_prefix + name for name in expected_commands)}
    actual_features = {feature for feature in features if feature.startswith(command_prefix + "performers.")}
    if expected_features - features or actual_features - expected_features:
        raise ValueError(f"Performer/expression capability mismatch: {expected_features - features}, {actual_features - expected_features}")
    return sorted(expected_features)
