"""Schema v42 caption templates, song fields and stack layout."""
from lead_in_style_schema import audit_dto
from orchestration_properties_schema import int64_pattern, nullable, obj, ref
from static_style_schema import CHANGES


def extend_text_blocks(schemas, metadata, schema_for, variants):
    stable = {"type": "string", "minLength": 1, "maxLength": 128, "pattern": r"\S"}
    inline = {"type": "string", "maxLength": 4096, "pattern": r"^[^\r\n\u0000]*$"}
    length = {"type": "number", "minimum": 0, "maximum": 65536}
    time = {"type": "string", "pattern": int64_pattern(), "x-int64-string": True}
    magnitude = int64_pattern()[1:-1]
    signed = {**time, "pattern": f"^(?:-?{magnitude}|-0*9223372036854775808)$"}
    align = {"type": "string", "enum": ["Start", "Center", "End"]}
    modes = ["BeforeFirstVisible", "BeforeFirstSung", "FullDuration", "AfterLastSung", "Custom"]
    presets = ["intro", "corner", "credits", "blank"]

    audit_dto(metadata, "StackLayoutSpecDto", dict(direction="String", mainAlign="String", crossAlign="String",
                                                   gapPx="Double", paddingPx="Double"))
    audit_dto(metadata, "SongFieldDto", dict(id="String", name="String", value="String"))
    audit_dto(metadata, "TextBlockTimingDto", {key: "String" for key in ("mode", "startUs", "endUs", "startOffsetUs", "endOffsetUs")})
    audit_dto(metadata, "TextBlockRangeDto", dict(startUs="String", endUs="String", warning="String"), nullable_fields=("warning",))
    audit_dto(metadata, "TextBlockTimingDefaultsDto", {mode[:1].lower() + mode[1:]: "TextBlockRangeDto" for mode in modes[:-1]})
    audit_dto(metadata, "TextBlockPresetStylesDto", {key: "CanonicalStyleDto" for key in presets})
    audit_dto(metadata, "TextBlockSpanDto", dict(id="String", fieldId="String", text="String", style="StyleChangeDto[]"),
              nullable_fields=("fieldId", "text"))
    audit_dto(metadata, "TextBlockRowDto", dict(id="String", hideWhenEmpty="Boolean", spaceAfterPx="Double",
                                               spans="TextBlockSpanDto[]", style="StyleChangeDto[]"))
    audit_dto(metadata, "SceneTextBlockDto", dict(enabled="Boolean", timing="TextBlockTimingDto", layout="StackLayoutSpecDto",
                                                 rows="TextBlockRowDto[]", style="StyleChangeDto[]"))
    audit_dto(metadata, "TextBlockEditDto", dict(id="String", name="String", parentId="String",
              placement="ProjectOrchestrationPlacementDto", referenceRect="ProjectOrchestrationReferenceRectDto",
              textBlock="SceneTextBlockDto", initialPreset="String"), nullable_fields=("parentId", "initialPreset"),
              optional_fields=("initialPreset",), write_null=("parentId",))
    schemas["TextBlockRangeDto"]["properties"].update(startUs=time, endUs=time)

    allowed = [(prop, name) for prop, name, *_ in CHANGES if prop.startswith(("typography.", "unsung.")) or prop == "opacity"]
    schemas["TextBlockStyleChange"] = {"oneOf": [ref(name + "Input") for _, name in allowed],
        "description": "节点、行和片段分别保存稀疏字形、未唱外观及不透明度，支持工程包材质和颜色表达式。同一效果整项与分量互斥。"}
    effects = ("unsung.shadow", "unsung.glow")
    style = {"type": "array", "items": ref("TextBlockStyleChange"), "maxItems": len(allowed) - len(effects),
             "allOf": [{"contains": {"properties": {"property": {"const": prop}}, "required": ["property"]},
                        "minContains": 0, "maxContains": 1} for prop, _ in allowed]}
    for whole in effects:
        leaves = [prop for prop, _ in allowed if prop.startswith(whole + ".")]
        style["allOf"].append({"if": {"contains": {"properties": {"property": {"const": whole}}}},
                               "then": {"not": {"contains": {"properties": {"property": {"enum": leaves}}}}}})

    for mode, suffix in (("request", "Input"), ("response", "")):
        def dto(name, fields):
            schema_for(name, mode)
            component = name + suffix
            if set(fields) != set(schemas[component]["properties"]):
                raise ValueError("Unreviewed caption properties: " + component)
            schemas[component].update(obj(fields, strict=mode == "request"))
            return ref(component)

        stack = dto("StackLayoutSpecDto", dict(direction={"type": "string", "enum": ["Vertical", "Horizontal"]},
                                               mainAlign=align, crossAlign=align, gapPx=length, paddingPx=length))
        field = dto("SongFieldDto", dict(id=stable, name=stable, value=inline))
        timing = dto("TextBlockTimingDto", dict(mode={"type": "string", "enum": modes}, startUs=time,
                                                endUs=time, startOffsetUs=signed, endOffsetUs=signed))
        span = dto("TextBlockSpanDto", dict(id=stable, fieldId=nullable(stable), text=nullable(inline), style=style))
        schemas["TextBlockSpanDto" + suffix].update(required=["id", "style"], oneOf=[
            {"properties": {"fieldId": stable, "text": {"type": "null"}}, "required": ["fieldId"]},
            {"properties": {"fieldId": {"type": "null"}, "text": inline}, "required": ["text"]}])
        row = dto("TextBlockRowDto", dict(id=stable, hideWhenEmpty={"type": "boolean"}, spaceAfterPx=length,
                                         spans={"type": "array", "items": span, "maxItems": 128}, style=style))
        block = dto("SceneTextBlockDto", dict(enabled={"type": "boolean"}, timing=timing,
                    layout={"allOf": [stack, {"properties": {"direction": {"const": "Vertical"}}}]},
                    rows={"type": "array", "items": row, "maxItems": 256}, style=style))
        if mode == "request":
            dto("TextBlockEditDto", dict(id={**stable, "pattern": "^node/[A-Za-z0-9_-]+$"}, name=stable,
                parentId=nullable(stable), placement=ref("ProjectOrchestrationPlacementDtoInput"),
                referenceRect=ref("ProjectOrchestrationReferenceRectDtoInput"), textBlock=block,
                initialPreset=nullable({"type": "string", "enum": presets, "description": "仅新建时可指定，原子绑定内置模板。"})))
            schemas["TextBlockEditDtoInput"]["required"].remove("initialPreset")
        else:
            schemas["ProjectOrchestrationResponse"]["properties"]["songFields"].update(maxItems=256)

    commands = [
        ("setStack", "SetStackCommandDto", dict(containerId="String", stack="StackLayoutSpecDto"),
         dict(containerId=stable, stack=nullable(ref("StackLayoutSpecDtoInput")))),
        ("setTextBlocks", "SetTextBlocksCommandDto", dict(songFields="SongFieldDto[]", blocks="TextBlockEditDto[]"),
         dict(songFields={"type": "array", "items": ref("SongFieldDtoInput"), "maxItems": 256},
              blocks={"type": "array", "items": ref("TextBlockEditDtoInput"), "maxItems": 2000})),
    ]
    for operation, clr, fields, values in commands:
        audit_dto(metadata, clr, fields, nullable_fields=("stack",) if operation == "setStack" else (), base="ProjectCommandDto")
        command = "orchestration." + operation
        schemas[clr + "Input"] = {**obj({"type": {"type": "string", "const": command}, **values}, strict=True),
                                  "x-clr-type": "MakoKaraGenerator.Backend.Contracts." + clr,
                                  "x-capability": "project-sessions.commands." + command}
        variants.append(ref(clr + "Input"))
        schemas["OrchestrationPropertiesCommandResultDto"]["properties"]["operation"]["enum"].append(operation)
