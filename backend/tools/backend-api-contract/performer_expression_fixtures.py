"""Contract 1.71.0 examples for performer annotations and style expressions."""

import copy

from performer_expression_schema import COMMANDS, EVALUATE_CAPABILITY, READ_CAPABILITY, WORKSHOP_CAPABILITY
from static_style_schema import WIRE_PROPERTIES, PROPERTIES

PREFIX = "performer-expression-"
PINK = {"red": 255, "green": 102, "blue": 170, "alpha": 255}
BLUE = {"red": 76, "green": 141, "blue": 255, "alpha": 255}
PERFORMER = {"id": "p1", "name": "A", "color": PINK}
EXPR = "performer.color ?? #fff"
STOPS_EXPR = "hardStops(performer.colors ?? [#fff])"
FEATURES = [READ_CAPABILITY, EVALUATE_CAPABILITY, WORKSHOP_CAPABILITY,
            *("project-sessions.commands." + name for name, *_ in COMMANDS)]


def refresh(previous):
    def update_summary(value):
        if isinstance(value, dict):
            if {"projectSessionId", "hostInstanceId", "lyricsLineCount"} <= value.keys():
                value.setdefault("performerCount", 0)
            for child in value.values():
                update_summary(child)
        elif isinstance(value, list):
            for item in value:
                update_summary(item)

    for case in previous:
        value = case["value"]
        if case["schema"] == "ProjectResolvedStyleResponse":
            if "style" in value:
                value.setdefault("definition", copy.deepcopy(value["style"]))
            value.setdefault("evaluationDiagnostics", [])
            value.setdefault("hasExpressions", False)
            value.setdefault("effectivePerformers", [])
        elif case["schema"] == "BackendCapabilitiesResponse" and isinstance(value.get("features"), list):
            value["features"].extend(feature for feature in FEATURES if feature not in value["features"])
        update_summary(value)

    baseline = {case["name"]: case["value"] for case in previous}
    cases = []

    def add(name, schema, value, valid=True):
        cases.append({"name": PREFIX + name, "schema": schema, "valid": valid, "value": value})

    query = {"expectedRevision": "4"}
    add("read-query", "ProjectPerformersQuery", query)
    add("read-query-extra", "ProjectPerformersQuery", {**query, "offset": 0}, False)
    add("read-query-missing-revision", "ProjectPerformersQuery", {}, False)
    add("read", "PerformersReadModelDto", {"revision": 4, "performers": [PERFORMER]})
    add("read-revision-number", "PerformersReadModelDto", {"revision": "4", "performers": []}, False)
    add("project-summary", "ProjectSessionSummaryResponse", {**baseline["recent-project-summary"], "performerCount": 1})
    add("capability-missing-evaluate", "BackendCapabilitiesResponse",
        {**baseline["p1p2-capabilities-upload-unlimited"], "features": [
            f for f in baseline["p1p2-capabilities-upload-unlimited"]["features"] if f != EVALUATE_CAPABILITY]}, False)

    targets = [{"kind": "branch", "branchId": "primary"},
               {"kind": "line", "branchId": "primary", "lineId": "line-1"},
               {"kind": "token", "branchId": "primary", "lineId": "line-1", "tokenId": "token-1"}]
    for kind, values in (
        ("performers.add", {"name": "A", "color": PINK}),
        ("performers.update", {"performerId": "p1", "color": BLUE}),
        ("performers.reorder", {"performerIds": ["p2", "p1"]}),
        ("performers.remove", {"performerId": "p1"}),
    ):
        add(kind, "ProjectCommandDtoInput", {"type": kind, **values})
    add("add-null-identity", "ProjectCommandDtoInput", {"type": "performers.add", "name": "A", "color": PINK, "id": None}, False)
    add("update-missing-changes", "ProjectCommandDtoInput", {"type": "performers.update", "performerId": "p1"}, False)
    add("reorder-duplicate", "ProjectCommandDtoInput", {"type": "performers.reorder", "performerIds": ["p1", "p1"]}, False)
    annotation = {"type": "lyrics.setPerformers", "targets": targets}
    for mode in ("inherit", "clear"):
        add("annotate-" + mode, "ProjectCommandDtoInput", {**annotation, "mode": mode})
    for mode in ("set", "add", "remove", "toggle"):
        add("annotate-" + mode, "ProjectCommandDtoInput", {**annotation, "mode": mode, "performerIds": ["p1", "p1"]})
    add("annotate-clear-with-ids", "ProjectCommandDtoInput", {**annotation, "mode": "clear", "performerIds": []}, False)
    add("annotate-set-without-ids", "ProjectCommandDtoInput", {**annotation, "mode": "set"}, False)
    add("annotate-duplicate-targets", "ProjectCommandDtoInput", {**annotation, "mode": "inherit", "targets": targets[:1] * 2}, False)
    add("annotate-token-without-line", "ProjectCommandDtoInput", {
        **annotation, "mode": "inherit", "targets": [{"kind": "token", "branchId": "primary", "tokenId": "token-1"}]}, False)

    token = {"id": "token-1", "text": "歌", "time": {}, "timingStatus": "missing"}
    line = {"branchId": "primary", "id": "line-1", "text": "歌", "time": {}, "timingStatus": "missing",
            "tokens": [token], "rubyAnnotations": []}
    branch = {"id": "primary", "name": "Main", "role": "primary", "timingMode": "independent", "lineCount": 1}
    for label, component, value in (("branch", "ProjectLyricBranchDto", branch), ("line", "ProjectLyricLineDto", line),
                                     ("token", "ProjectLyricTokenDto", token)):
        add(label + "-inherit", component, value)
        add(label + "-clear", component, {**value, "performerIds": []})
        add(label + "-set", component, {**value, "performerIds": ["p1"]})
        add(label + "-null-ids", component, {**value, "performerIds": None}, False)

    material = {"kind": "expression", "expression": EXPR}
    patch = {"type": "styles.patch", "targets": [{"kind": "project"}]}
    expression_paths = [prop for prop in WIRE_PROPERTIES if prop not in PROPERTIES]
    add("material", "StyleMaterialDto", material)
    add("material-empty", "StyleMaterialDtoInput", {**material, "expression": " "}, False)
    add("patch", "ProjectCommandDtoInput", {**patch, "changes": [{"property": "unsung.fill", "value": material},
        *({"property": prop, "value": EXPR if i % 2 else None} for i, prop in enumerate(expression_paths))]})
    add("patch-color-alias-conflict", "ProjectCommandDtoInput", {**patch, "changes": [
        {"property": "unsung.glow.color", "value": PINK}, {"property": "unsung.glow.colorExpression", "value": EXPR}]}, False)
    restore = {"type": "styles.restore", "targets": targets[2:], "properties": expression_paths}
    add("restore", "ProjectCommandDtoInput", restore)
    add("restore-color-alias-conflict", "ProjectCommandDtoInput", {**restore, "properties": [
        "unsung.glow.color", "unsung.glow.colorExpression"]}, False)

    gradient = {"kind": "linear", "angleDegrees": 0, "centerX": 0.5, "centerY": 0.5, "radiusX": 0.5, "radiusY": 0.5,
                "coordinateSpace": "line", "colorSpace": "linearRgb", "huePath": "shorter", "stopsExpression": STOPS_EXPR}
    static_stops = [{"offset": 0, "color": PINK}, {"offset": 1, "color": BLUE}]
    add("gradient-expression-no-stops", "StyleGradientDtoInput", gradient)
    add("gradient-expression-empty-stops", "StyleGradientDto", {**gradient, "stops": []})
    add("gradient-expression-null-source", "StyleGradientDtoInput", {**gradient, "stopsExpression": None, "stops": static_stops})
    add("gradient-expression-with-static-stops", "StyleGradientDtoInput", {**gradient, "stops": static_stops}, False)
    add("gradient-no-stops-or-expression", "StyleGradientDtoInput", {**gradient, "stopsExpression": None}, False)
    for name, component in (("style-v2-template", "StaticTemplateDefinitionDtoInput"),
                            ("p3-workshop-full-definition", "FullTemplateDefinitionDtoInput")):
        definition = copy.deepcopy(baseline[name])
        definition["style"]["unsung"]["fill"] = {"kind": "gradient", "gradient": gradient}
        definition["style"]["sung"]["fill"] = material
        add("template-" + name, component, definition)
        add("template-alias-property-" + name, component,
            {**definition, "properties": ["unsung.shadow.colorExpression"]}, False)
    resolved = {**baseline["basic-business-resolved-style"], "effectivePerformers": [PERFORMER], "hasExpressions": True}
    resolved = copy.deepcopy(resolved)
    resolved["definition"]["unsung"]["fill"] = material
    resolved["style"]["unsung"]["fill"] = {"kind": "solid", "color": PINK}
    add("resolved", "ProjectResolvedStyleResponse", resolved)
    failed = copy.deepcopy(resolved)
    failed["definition"]["unsung"]["fill"]["expression"] = "lighten(#112233, 1 / (1 - performer.count))"
    failed["style"]["unsung"]["fill"]["color"] = dict.fromkeys(("red", "green", "blue", "alpha"), 255)
    failed["evaluationDiagnostics"] = [{"propertyPath": "unsung.fill", "code": "NonFiniteNumber", "message": "数值运算产生了非有限结果。"}]
    add("resolved-fallback", "ProjectResolvedStyleResponse", failed)
    for field in ("definition", "evaluationDiagnostics"):
        add("resolved-missing-" + field, "ProjectResolvedStyleResponse", {k: v for k, v in resolved.items() if k != field}, False)
    add("resolved-missing-performers", "ProjectResolvedStyleResponse",
        {key: value for key, value in resolved.items() if key != "effectivePerformers"}, False)

    expected = {"source": STOPS_EXPR, "expectedResult": "stops", "scenarios": [[], [PINK], [PINK, BLUE]]}
    add("evaluate-request", "StyleExpressionEvaluateRequestDtoInput", expected)
    add("evaluate-unknown-kind", "StyleExpressionEvaluateRequestDtoInput", {**expected, "expectedResult": "gradient"}, False)
    add("evaluate-too-many-scenarios", "StyleExpressionEvaluateRequestDtoInput", {**expected, "scenarios": [[]] * 9}, False)
    add("evaluate-too-many-colors", "StyleExpressionEvaluateRequestDtoInput", {**expected, "scenarios": [[PINK] * 17]}, False)
    add("evaluate-null-color", "StyleExpressionEvaluateRequestDtoInput", {**expected, "scenarios": [[None]]}, False)
    add("evaluate-stops-response", "StyleExpressionEvaluateResponseDto", {
        "valid": True, "usesPerformer": True, "diagnostics": [],
        "results": [{"valid": True, "foldedToSolid": False, "stops": static_stops, "diagnostics": []}]})
    add("evaluate-folded-response", "StyleExpressionEvaluateResponseDto", {
        "valid": True, "usesPerformer": True, "diagnostics": [], "results": [
            {"valid": True, "foldedToSolid": True, "stops": [{"offset": 0, "color": PINK}, {"offset": 1, "color": PINK}],
             "color": PINK, "diagnostics": []}]})
    add("evaluate-diagnostic-response", "StyleExpressionEvaluateResponseDto", {
        "valid": False, "usesPerformer": False, "results": [],
        "diagnostics": [{"code": "TypeMismatch", "message": "应返回颜色。", "offset": 0, "length": 15}]})

    palette = {"mode": "duet", "colors": [PINK, BLUE]}
    add("workshop-palette", "WorkshopSimulatedPerformersDtoInput", palette)
    add("workshop-palette-length", "WorkshopSimulatedPerformersDtoInput", {**palette, "colors": [PINK]}, False)
    add("workshop-palette-custom-default", "WorkshopSimulatedPerformersDtoInput", {"mode": "custom"})
    preview = {**baseline["p3-workshop-preview-full-workshop"], "simulatedPerformers": palette}
    add("workshop-preview", "TemplatePreviewSessionRequest", preview)
    add("default-preview-with-palette", "TemplatePreviewSessionRequest",
        {**baseline["p3-workshop-preview-old-default"], "simulatedPerformers": palette}, False)
    gpu = baseline["gpu-stream-create-template"]
    add("workshop-gpu", "GpuPreviewStreamCreateRequest", {
        **gpu, "templateSource": {**gpu["templateSource"], "simulatedPerformers": palette}})
    add("template-version-mismatch", "TemplateVersionMismatchError", {"code": "commandRejected", "field": "schemaVersion",
        "failureCode": "TemplateVersionMismatch", "message": "模板版本为 10，预期为 11。", "protocolVersion": "1"})

    return previous + cases
