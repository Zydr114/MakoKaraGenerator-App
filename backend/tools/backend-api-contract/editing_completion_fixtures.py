"""Synthetic examples for editing commands and read models."""
import copy
import json

from lead_in_presentation_fixtures import custom_scene_appearance, volume_bars_style


def cases():
    out = []

    def add(name, schema, value, valid=True):
        out.append(dict(name="editing-completion-" + name, schema=schema, value=copy.deepcopy(value), valid=valid))

    settings = dict(includeOpening=True, includeLongGaps=True, gapThresholdUs="5000000", durationUs="3000000",
                    excludedLineIds=[])
    paragraphs = dict(gapThresholdUs="8000000", leadUs="0")
    override = volume_bars_style()
    override["placement"]["position"] = "AboveStart"
    cue_fields = dict(branchId="branch", leadInId="cue", name=None, targetLineId="line", durationUs="3000000",
                      enabled=True, styleOverride=None)
    stack = dict(direction="Vertical", mainAlign="Start", crossAlign="Center", gapPx=10, paddingPx=8)
    song_field = dict(id="title", name="歌曲名称", value="试唱")
    timing = dict(mode="BeforeFirstVisible", startUs="0", endUs="0", startOffsetUs="0", endOffsetUs="-100000")
    span = dict(id="value", fieldId="title", style=[dict(property="typography.isBold", value=True)])
    row = dict(id="row", hideWhenEmpty=True, spaceAfterPx=6, spans=[span], style=[])
    block = dict(enabled=True, layout=stack, timing=timing, rows=[row], style=[dict(property="typography.fontSizePx", value=64)])
    edit = dict(id="node/intro", name="片头信息", parentId=None, textBlock=block,
                placement=dict(x=.5, y=.35, anchor="Center", rotationDegrees=0, scale=1), referenceRect=dict(widthRatio=.8, heightRatio=.5))
    commands = [
        ("SetStackCommandDtoInput", dict(type="orchestration.setStack", containerId="group", stack=stack)),
        ("SetTextBlocksCommandDtoInput", dict(type="orchestration.setTextBlocks", songFields=[song_field], blocks=[dict(edit, initialPreset="intro")])),
        ("SetOrchestrationParagraphsCommandDtoInput", dict(type="orchestration.setParagraphs", branchId="branch", paragraphs=paragraphs)),
        ("SetOrchestrationLayoutKindCommandDtoInput", dict(type="orchestration.setLayoutKind", containerId="container", kind="Auto", slotIds=[], newSlotCount=0)),
        ("SetLeadInGenerationCommandDtoInput", dict(type="orchestration.setLeadInGeneration", branchId="branch", settings=settings)),
        ("PreviewLeadInGenerationCommandDtoInput", dict(type="orchestration.previewLeadInGeneration", branchId="branch", settings=settings)),
        ("ApplyLeadInGenerationCommandDtoInput", dict(type="orchestration.applyLeadInGeneration", branchId="branch", settings=settings, selectedLineIds=["line"])),
        ("DeleteLeadInAndExcludeCommandDtoInput", dict(type="orchestration.deleteLeadInAndExclude", branchId="branch", leadInId="leadIn")),
        ("CreateOrchestrationLeadInCommandDtoInput", dict(type="orchestration.createLeadIn", **cue_fields)),
        ("UpdateOrchestrationLeadInCommandDtoInput", dict(type="orchestration.updateLeadIn", **cue_fields)),
        ("DeleteOrchestrationLeadInCommandDtoInput", dict(type="orchestration.deleteLeadIn", branchId="branch", leadInId="cue")),
    ]
    by_op = {value["type"].split(".")[-1]: (schema, value) for schema, value in commands}
    metadata = dict(expectedRevision="0", requestId="fixture", hostInstanceId="host", validUntilUtc="2026-10-18T10:00:00Z")
    for schema, value in commands:
        operation = value["type"].split(".")[-1]
        add(operation, schema, value)
        add(operation + "-union", "ProjectCommandDtoInput", value)
        add(operation + "-envelope", "ProjectCommandRequest", {**metadata, "command": value})
        for field in value:
            bad = copy.deepcopy(value); del bad[field]
            add(operation + "-missing-" + field, schema, bad, False)
        for field, extra in (("unknown", True), ("target", None), ("analysisJobId", None), ("startUs", None), ("endUs", None)):
            add(operation + "-extra-" + field, schema, {**value, field: extra}, False)
        add(operation + "-wrong-type", schema, {**value, "type": "Orchestration." + operation}, False)
        for field in ("branchId", "targetLineId", "leadInId", "containerId"):
            if field in value:
                limit = 4096 if field == "leadInId" and operation != "createLeadIn" else 128
                for suffix, bad in (("blank", " \t"), ("long", "x" * (limit + 1)), ("null", None), ("number", 1)):
                    add(operation + "-" + field + "-" + suffix, schema, {**value, field: bad}, False)
    add("stack-create", "CreateOrchestrationNodeCommandDtoInput", dict(type="orchestration.createNode", kind="stack", parentId=None, name="署名", slotCount=None))
    add("stack-clear", "SetStackCommandDtoInput", dict(type="orchestration.setStack", containerId="group", stack=None))
    add("stack-negative", "StackLayoutSpecDtoInput", dict(stack, gapPx=-1), False)
    add("span-two-sources", "TextBlockSpanDtoInput", dict(span, text="歌名"), False)
    add("span-missing-source", "TextBlockSpanDtoInput", dict(id="x", style=[]), False)
    add("span-newline", "TextBlockSpanDtoInput", dict(id="x", text="a\nb", style=[]), False)
    add("span-duplicate-style", "TextBlockSpanDtoInput", dict(span, style=span["style"] * 2), False)
    add("span-wipe", "TextBlockSpanDtoInput", dict(span, style=[dict(property="wipe.featherRatio", value=.1)]), False)
    add("text-block-update", "TextBlockEditDtoInput", edit)
    add("text-block-unknown-preset", "TextBlockEditDtoInput", dict(edit, initialPreset="other"), False)
    for effect in ("unsung.shadow", "unsung.glow"):
        leaf = dict(property=effect + ".opacity", value=.6)
        add("span-sparse-" + effect, "TextBlockSpanDtoInput", dict(span, style=[leaf]))
        add("span-conflict-" + effect, "TextBlockSpanDtoInput", dict(span, style=[leaf, dict(property=effect, value=None)]), False)
    material = dict(kind="package", packageId="ink", revision="sha256:" + "a" * 64, exportId="brush", parametersJson="{}")
    add("span-material", "TextBlockSpanDtoInput", dict(span, style=[dict(property="unsung.fill", value=material)]))
    add("text-block-horizontal", "SceneTextBlockDtoInput", dict(block, layout=dict(stack, direction="Horizontal")), False)
    add("text-block-timing-min", "TextBlockTimingDtoInput", dict(timing, endOffsetUs="-9223372036854775808"))
    add("text-block-timing-range", "TextBlockTimingDtoInput", dict(timing, endOffsetUs="-9223372036854775809"), False)
    add("text-block-timing-numeric", "TextBlockTimingDtoInput", dict(timing, endOffsetUs=1), False)
    paragraph_schema, paragraph_command = by_op["setParagraphs"]
    add("setParagraphs-clear", paragraph_schema, dict(paragraph_command, paragraphs=None))
    add("setParagraphs-leading-zeros", paragraph_schema,
        dict(paragraph_command, paragraphs=dict(gapThresholdUs="08000000", leadUs="001500000")))
    for label, invalid in (
        ("missing-gap", dict(leadUs="0")), ("missing-lead", dict(gapThresholdUs="1")),
        ("zero-gap", dict(paragraphs, gapThresholdUs="00")), ("overflow", dict(paragraphs, gapThresholdUs="9223372036854775808")),
        ("negative-lead", dict(paragraphs, leadUs="-1")), ("number", dict(paragraphs, leadUs=1)), ("unknown", dict(paragraphs, extra=True))):
        add("setParagraphs-" + label, paragraph_schema, dict(paragraph_command, paragraphs=invalid), False)
    add("properties-result-setParagraphs", "OrchestrationPropertiesCommandResultDto",
        dict(operation="setParagraphs", branchId="branch", changed=True))
    add("slot-retain-until-replacement", "SetOrchestrationSlotAnimationCommandDtoInput",
        dict(type="orchestration.setSlotAnimation", containerId="container",
             slotAnimation=dict(revealMode="Progress", revealProgress=.5, revealDelayUs="0", revealLeadUs="0",
                                maxVisibleLines=2, conflictPolicy="QueueUntilSlotFree", retentionPolicy="UntilSlotReplacement")))
    for operation in ("createLeadIn", "updateLeadIn"):
        schema, command = by_op[operation]
        add(operation + "-with-override", schema, {**command, "styleOverride": override})
        add(operation + "-legacy-indicator", schema, {**command, "indicatorContainerId": "legacy-container"}, False)
        for value in ("0", "-1", "9223372036854775808", 3000000):
            add(operation + "-invalid-duration-" + str(value), schema, {**command, "durationUs": value}, False)
        add(operation + "-signed-duration", schema, {**command, "durationUs": "+03000000"})
    for operation in ("updateLeadIn", "deleteLeadIn", "deleteLeadInAndExclude"):
        schema, command = by_op[operation]
        add(operation + "-generated-identity", schema, {**command, "leadInId": "x" * 4096})
    for operation, fields in (
        ("createCountdown", dict(parentId="root", name=None, count=4)),
        ("setLeadInAttachment", dict(branchId="branch", leadInId="cue", containerId="legacy", mode="FixedParent")),
        ("addMark", dict(containerId="legacy", text="3")),
        ("setMarkText", dict(nodeId="legacy-mark", text="3")),
        ("reorderMarks", dict(containerId="legacy", orderedIds=["legacy-mark"])),
        ("spaceMarks", dict(containerId="legacy")),
        ("setCountdownAppearance", dict(containerId="legacy", appearance=custom_scene_appearance())),
        ("setCountdownPresentation", dict(containerId="legacy", animation=None,
            shape=dict(kind="Circle", barMinHeightRatio=.45, svgXml=None, svgColorMode="SilhouetteStyle"))),
        ("setMarkAppearance", dict(nodeId="legacy-mark", changes=[])),
    ):
        add("retired-" + operation, "ProjectCommandDtoInput", dict(type="orchestration." + operation, **fields), False)
    add("set-generation-clear", by_op["setLeadInGeneration"][0], {**by_op["setLeadInGeneration"][1], "settings": None})
    for op in ("previewLeadInGeneration", "applyLeadInGeneration"):
        schema, command = by_op[op]
        add(command["type"] + "-null-settings", schema, {**command, "settings": None}, False)
    for field, bad in (("includeOpening", None), ("durationUs", "0"), ("gapThresholdUs", "-1"),
                       ("indicatorContainerId", None), ("excludedLineIds", ["line", "line"])):
        add("settings-invalid-" + field, "LeadInGenerationSettingsDtoInput", {**settings, field: bad}, False)
    add("settings-response", "LeadInGenerationSettingsDto", settings)
    add("settings-response-legacy-indicator", "LeadInGenerationSettingsDto", {**settings, "indicatorContainerId": None}, False)
    for field in settings:
        bad = copy.deepcopy(settings); del bad[field]
        add("settings-missing-" + field, "LeadInGenerationSettingsDtoInput", bad, False)
    layout_schema, layout = by_op["setLayoutKind"]
    for name, changes, valid in (
        ("sequence-new", dict(kind="SlotSequence", newSlotCount=2), True),
        ("sequence-existing", dict(kind="SlotSequence", slotIds=["slot"], newSlotCount=0), True),
        ("sequence-empty", dict(kind="SlotSequence"), False),
        ("auto-new-slot", dict(newSlotCount=1), False), ("auto-existing-slot", dict(slotIds=["slot"]), False),
        ("sequence-duplicate", dict(kind="SlotSequence", slotIds=["slot", "slot"]), False),
        ("sequence-too-many-new", dict(kind="SlotSequence", newSlotCount=65), False),
        ("wrong-case", dict(kind="auto"), False)):
        add("layout-" + name, layout_schema, {**layout, **changes}, valid)
    for descendants in (False, True):
        add("node-preset-" + str(descendants), "PresetApplicationTargetDtoInput", dict(kind="node", nodeId="node", includeDescendants=descendants))
    node = dict(kind="node", nodeId="node", includeDescendants=True)
    for field in ("nodeId", "includeDescendants"):
        bad = copy.deepcopy(node); del bad[field]
        add("node-preset-missing-" + field, "PresetApplicationTargetDtoInput", bad, False)
        add("node-preset-null-" + field, "PresetApplicationTargetDtoInput", {**node, field: None}, False)
    for field, value in (("branchId", "branch"), ("lineId", "line"), ("tokenId", "token"), ("unknown", None), ("includeDescendants", "true")):
        add("node-preset-invalid-" + field, "PresetApplicationTargetDtoInput", {**node, field: value}, False)
    add("node-preset-null-irrelevant", "PresetApplicationTargetDtoInput", {**node, "branchId": None, "lineId": None, "tokenId": None})
    for kind, fields in (("project", {}), ("branch", dict(branchId="branch")), ("line", dict(branchId="branch", lineId="line")),
                         ("token", dict(branchId="branch", lineId="line", tokenId="token"))):
        add("legacy-preset-null-" + kind, "PresetApplicationTargetDtoInput", dict(kind=kind, nodeId=None, includeDescendants=None, **fields))
        add("legacy-preset-nonnull-node-" + kind, "PresetApplicationTargetDtoInput", dict(kind=kind, nodeId="node", **fields), False)
    request = dict(expectedRevision="0", mode="time", timeUs="0", width=320, height=180, alphaMode="opaque")
    add("measurement-time", "SceneMeasurementRequest", request)
    add("measurement-geometry", "SceneMeasurementRequest", {**request, "geometryOnly": True})
    add("measurement-geometry-null", "SceneMeasurementRequest", {**request, "geometryOnly": None}, False)
    add("measurement-geometry-layout", "SceneMeasurementRequest", {**request, "geometryOnly": True, "mode": "layout", "timeUs": None}, False)
    add("measurement-geometry-candidate", "SceneMeasurementRequest", {**request, "geometryOnly": True, "previewId": "p",
        "candidateRevision": "c", "expectedPreviewGeneration": "0"}, False)
    add("measurement-layout", "SceneMeasurementRequest", {**request, "mode": "layout", "timeUs": None})
    for field in request:
        bad = copy.deepcopy(request); del bad[field]
        add("measurement-missing-" + field, "SceneMeasurementRequest", bad, False)
    for name, changes in (("time-null", dict(timeUs=None)), ("layout-time", dict(mode="layout")), ("mode-case", dict(mode="Time")),
        ("leading-zero", dict(timeUs="00")), ("revision-sign", dict(expectedRevision="+1")), ("negative-time", dict(timeUs="-1")),
        ("zero-width", dict(width=0)), ("width-over", dict(width=1281)), ("height-over", dict(height=721)),
        ("alpha-case", dict(alphaMode="Opaque")), ("metadata", dict(metadata={})), ("extra", dict(unknown=True))):
        add("measurement-invalid-" + name, "SceneMeasurementRequest", {**request, **changes}, False)
    line = dict(projectSessionId="session", projectRevision="0", branchId="branch", lineId="line", localTransform=None, protocolVersion="1")
    add("line-presentation-none", "ProjectLinePresentationResponse", line)
    for field in ("localTransform",):
        bad = copy.deepcopy(line); del bad[field]
        add("line-presentation-missing-" + field, "ProjectLinePresentationResponse", bad, False)
    query = dict(expectedRevision="0", branchId="branch", lineId="line")
    add("line-presentation-query", "ProjectLinePresentationQuery", query)
    for field in query:
        bad = copy.deepcopy(query); del bad[field]
        add("line-presentation-query-missing-" + field, "ProjectLinePresentationQuery", bad, False)
    add("line-presentation-query-extra", "ProjectLinePresentationQuery", {**query, "unknown": "x"}, False)
    cue = dict(id="cue", enabled=True, targetLineId="line", durationUs="3000000", origin="Generated", styleOverride=None)
    program = dict(id="program", branchId="branch", rootContainerId="root", defaultContainerId="container",
                   clips=[], leadIns=[cue], leadInGeneration=None, leadInStyle=volume_bars_style(), paragraphs=paragraphs)
    node = dict(id="root", placement=dict(x=-2, y=3, anchor="RightCenter", rotationDegrees=-45, scale=1.5),
                referenceRect=dict(widthRatio=1, heightRatio=1))
    defaults = dict(beforeFirstVisible=dict(startUs="0", endUs="2000000"), beforeFirstSung=dict(startUs="0", endUs="5000000"),
                    fullDuration=dict(startUs="0", endUs="60000000"), afterLastSung=dict(startUs="60000000", endUs="60000000"))
    caption = {name: value for name, value in edit.items() if value is not None}
    caption["textBlockRange"] = dict(startUs="0", endUs="1900000")
    appearance = custom_scene_appearance()
    base = dict(typography=appearance["typography"], unsung=appearance["pending"], sung=appearance["elapsed"],
                ruby=dict(relativeScale=None, gapPx=None), wipe=dict(featherRatio=.2, highlight=None),
                verticalCenterRatio=.5, horizontalAlignment="center", opacity=1, scale=1)
    caption["textBlockBaseStyle"] = base
    add("stack-new-text-block", "ProjectOrchestrationNodeDto", dict(node, id="stack", newTextBlockPresetStyles={
        key: dict(base, opacity=.6) for key in ("intro", "corner", "credits", "blank")},
        layout=dict(kind="Stack", safeArea=dict(left=0, top=0, right=1, bottom=1),
                    maxWidthRatio=.9, slotIds=[], slotAnimation=None, stack=stack)))
    orchestration = dict(projectSessionId="session", projectRevision="0", nodes=[node, caption], programs=[program],
                         protocolVersion="1", songFields=[song_field], textBlockTimingDefaults=defaults,
                         textBlockPresetStyles={key: base for key in ("intro", "corner", "credits", "blank")})
    add("orchestration-projection", "ProjectOrchestrationResponse", orchestration)
    add("orchestration-empty", "ProjectOrchestrationResponse", {**orchestration, "programs": []})
    add("program-null-style", "ProjectOrchestrationProgramDto", {**program, "leadInStyle": None})
    add("program-paragraphs-disabled", "ProjectOrchestrationProgramDto", {**program, "paragraphs": None})
    for field in ("leadInGeneration", "leadInStyle", "paragraphs"):
        add("program-missing-" + field, "ProjectOrchestrationProgramDto",
            {key: value for key, value in program.items() if key != field}, False)
    add("cue-inherited-style", "ProjectOrchestrationLeadInDto", cue)
    add("cue-explicit-style", "ProjectOrchestrationLeadInDto",
        {**cue, "origin": "Manual", "styleOverride": override, "startUs": "0", "endUs": "3000000"})
    add("cue-missing-override", "ProjectOrchestrationLeadInDto",
        {key: value for key, value in cue.items() if key != "styleOverride"}, False)
    generation = dict(operation="previewLeadInGeneration", branchId="branch", settings=settings, candidates=[], diagnostics=[], selectedLineIds=[], changed=False)
    cleared = {key: value for key, value in generation.items() if key != "settings"}
    add("generation-result-cleared", "LeadInGenerationCommandResultDto",
        {**cleared, "operation": "setLeadInGeneration", "changed": True})
    add("generation-preview-result-missing-settings", "LeadInGenerationCommandResultDto", cleared, False)
    add("generation-apply-result", "LeadInGenerationCommandResultDto",
        {**generation, "operation": "applyLeadInGeneration", "selectedLineIds": ["line"], "changed": True})
    for status, reason in (("New", "None"), ("Update", "None"), ("Remove", "NotEligible"), ("Preserved", "ExistingManual"), ("Skipped", "MissingLineTime")):
        candidate = dict(targetLineId="line", status=status, reason=reason)
        if status in ("New", "Update"):
            candidate.update(proposed=cue, startUs="0", endUs="3000000", anchor=dict(timeUs="3000000", timingStatus="Confirmed", usesLineTime=True, hasMissingPrefix=False))
        if status in ("Update", "Remove", "Preserved"):
            candidate["existing"] = cue
        add("generation-status-" + status, "LeadInGenerationCommandResultDto", {**generation, "candidates": [candidate]})
    for reason in ("None", "MissingLineTime", "UnknownPrecedingTime", "TooShort", "NotEligible", "ExistingManual", "Disabled", "Excluded", "TimingConflict"):
        add("generation-reason-" + reason, "LeadInGenerationCandidateDto", dict(targetLineId="line", status="Skipped", reason=reason))
    add("generation-invalid-status", "LeadInGenerationCandidateDto", dict(targetLineId="line", status="Suggested", reason="None"), False)
    add("generation-invalid-reason", "LeadInGenerationCandidateDto", dict(targetLineId="line", status="Skipped", reason="Unknown"), False)
    for field in ("candidates", "diagnostics", "selectedLineIds", "changed"):
        bad = copy.deepcopy(generation); del bad[field]
        add("generation-result-missing-" + field, "LeadInGenerationCommandResultDto", bad, False)
    add("properties-result-setLayoutKind", "OrchestrationPropertiesCommandResultDto", dict(operation="setLayoutKind", changed=False))
    add("properties-result-retired-operation", "OrchestrationPropertiesCommandResultDto",
        dict(operation="setLeadInAttachment", changed=True), False)
    result_schema = "OrchestrationLeadInCommandResultDto"
    set_style_result = dict(operation="setProgramLeadInStyle", branchId="branch", changed=True)
    add("lead-in-result-program-style", result_schema, set_style_result)
    add("lead-in-result-program-unexpected-cue", result_schema, {**set_style_result, "leadInId": "cue"}, False)
    for operation in ("createLeadIn", "updateLeadIn", "deleteLeadIn", "deleteLeadInAndExclude"):
        result = dict(operation=operation, branchId="branch", leadInId="cue", changed=True)
        add("lead-in-result-" + operation, result_schema, result)
        add("lead-in-result-missing-cue-" + operation, result_schema, {**set_style_result, "operation": operation}, False)
    add("lead-in-result-retired-operation", result_schema, {**set_style_result, "operation": "createCountdown"}, False)
    element = dict(id="container", kind="container", representative=False, visible=False, opacity=1, geometryStatus="notVisible",
                   worldMatrix=None, pivot=None, worldCorners=[], fixedReference=None, editReference=None)
    measurement = dict(sourceSha256="a" * 64, sampleInputFingerprint="b" * 64, sourceProfile="static-lyrics-scene-v1",
                       samplingProfile="layout-reference-v1", mode="layout", timeUs=None, canvasWidth=1920, canvasHeight=1080,
                       width=320, height=180, alphaMode="transparent", elements=[element], pngSha256="c" * 64, png="iVBORw0KGgo=",
                       fallbackDiagnostics=[])
    response = dict(projectSessionId="session", projectRevision="0", measurement=measurement, protocolVersion="1")
    add("measurement-response", "SceneMeasurementResponse", response)
    geometry = dict(measurement, mode="time", samplingProfile="time-geometry-v1", timeUs="0", png=None, pngSha256=None)
    add("measurement-geometry-response", "SceneMeasurementDataDto", geometry)
    add("measurement-geometry-invalid-png", "SceneMeasurementDataDto", dict(geometry, png=measurement["png"]), False)
    add("measurement-time-missing-image", "SceneMeasurementDataDto", dict(geometry, samplingProfile="time-v1"), False)
    add("measurement-response-png-array", "SceneMeasurementDataDto", {**measurement, "png": [137, 80, 78, 71]}, False)
    for name, changes in (("time-null", dict(mode="time", samplingProfile="time-v1")),
                          ("profile-mode", dict(samplingProfile="time-v1")), ("private-profile", dict(samplingProfile="line-reference-v1"))):
        add("measurement-response-invalid-" + name, "SceneMeasurementDataDto", {**measurement, **changes}, False)
    for field in ("worldMatrix", "pivot", "fixedReference", "editReference"):
        bad = copy.deepcopy(element); del bad[field]
        add("measurement-element-missing-" + field, "SceneMeasurementElementDto", bad, False)
    for field, bad in (("kind", "token"), ("geometryStatus", "estimated")):
        add("measurement-element-invalid-" + field, "SceneMeasurementElementDto", {**element, field: bad}, False)
    add("measurement-element-retired-mark", "SceneMeasurementElementDto", {**element, "kind": "mark"}, False)
    return out


def package_measurement_cases():
    """Contract 1.32.1 correction for already implemented measurement sources."""
    measurement = next(case["value"]["measurement"] for case in cases()
                       if case["name"] == "editing-completion-measurement-response")
    return [{"name": "measurement-source-profile-" + profile, "schema": "SceneMeasurementDataDto",
             "value": {**copy.deepcopy(measurement), "sourceProfile": profile}, "valid": valid}
            for profile, valid in (("package-lyrics-scene-v1", True),
                                   ("package-lyrics-scene-presets-v1", True),
                                   ("package-lyrics-scene-presets-v2", False))]


if __name__ == "__main__":
    print(json.dumps({"cases": cases()}, ensure_ascii=False, indent=2))
