"""HTTP wire schemas for the complete inline lead-in style."""
from orchestration_properties_schema import nullable, ref


def audit_dto(metadata, name, fields, nullable_fields=(), optional_fields=(), *, base=None, write_null=()):
    info = metadata[name]
    if info["kind"] != "record" or info["baseType"] != base:
        raise ValueError("Unreviewed editing DTO base: " + name)
    properties = {p["name"]: p for p in info["properties"] if base is None or p["declaringType"] == name}
    if {field: p["type"] for field, p in properties.items()} != fields:
        raise ValueError("Unreviewed editing DTO fields/types: " + name)
    for field, prop in properties.items():
        if (prop["nullable"] != (field in nullable_fields) or prop["optional"] != (field in optional_fields)
                or prop["defaultValue"] is not None or prop["writeNull"] != (field in write_null)):
            raise ValueError(f"Unreviewed editing DTO nullability/defaults/serialization: {name}.{field}")


def extend_lead_in_style_schemas(schemas, dto):
    def choice(*values):
        return {"type": "string", "enum": list(values)}

    def bounds(minimum, maximum, kind="number"):
        return {"type": kind, "minimum": minimum, "maximum": maximum}

    def bounded_time(pattern, minimum, maximum):
        return {"type": "string", "pattern": pattern, "x-int64-string": True,
                "description": f"整数微秒字符串，范围 {minimum}..{maximum}。"}

    placement_fields = {"position": "String", "gapMode": "String", "gapPx": "Double",
                        "offsetXPx": "Double", "offsetYPx": "Double"}
    size_mode = choice("Auto", "FixedPx")
    placement = {
        "position": choice("InlinePrefix", "AboveStart", "AboveCenter"), "gapMode": size_mode,
        "gapPx": bounds(0, 512), "offsetXPx": bounds(-2000, 2000), "offsetYPx": bounds(-2000, 2000),
    }
    shape_fields = {
        "kind": "String", "count": "Int32", "sizeMode": "String", "sizeRatio": "Double", "fixedSizePx": "Double",
        "spacingRatio": "Double", "heightRatio": "Double", "columnWidthRatio": "Double", "verticalAlign": "String",
        "cornerRadiusRatio": "Double", "markTexts": "String[]", "svgXml": "String", "svgColorMode": "String",
    }
    svg = {"type": "string", "minLength": 1, "maxLength": 65536, "pattern": r"\S",
           "x-max-utf8-bytes": 65536}
    shape = {
        "kind": choice("VolumeBars", "Circle", "RoundedRect", "Capsule", "Diamond", "Star", "MusicNote", "Text", "CustomSvg"),
        "count": bounds(1, 16, "integer"), "sizeMode": size_mode, "sizeRatio": bounds(0.15, 2),
        "fixedSizePx": bounds(4, 512), "spacingRatio": bounds(0, 2), "heightRatio": bounds(1, 6),
        "columnWidthRatio": bounds(0.08, 1), "verticalAlign": choice("Top", "Center", "Bottom"),
        "cornerRadiusRatio": bounds(0, 0.5),
        "markTexts": {"type": "array", "maxItems": 16, "items": {"type": "string", "pattern": r"\S",
                      "minLength": 1, "maxLength": 64, "x-max-utf16-code-units": 64}},
        "svgXml": nullable(svg), "svgColorMode": choice("SilhouetteStyle", "OriginalColor"),
    }
    shape_rules = [{
        "if": {"properties": {"kind": {"const": "CustomSvg"}}},
        "then": {"properties": {"svgXml": svg}},
        "else": {"properties": {"svgXml": {"type": "null"}}},
    }, {
        "if": {"properties": {"kind": {"const": "Text"}}},
        "then": {"oneOf": [
            {"properties": {"count": {"const": count}, "markTexts": {"minItems": count, "maxItems": count}}}
            for count in range(1, 17)
        ]},
        "else": {"properties": {"markTexts": {"maxItems": 0}}},
    }]
    animation_fields = {
        "mode": "String", "direction": "String", "flashCount": "Int32", "flashDurationRatio": "Double",
        "flashMinOpacity": "Double", "flashTransitionRatio": "Double", "featherRatio": "Double",
        "extinguishTransitionRatio": "Double", "slideAngleDeg": "Double", "slideDistancePx": "Double",
        "waitingTimeUs": "String", "timeOffsetUs": "String",
    }
    animation = {
        "mode": choice("BlinkThenStepFill", "BlinkThenWipeFill", "ExtinguishFade", "ExtinguishSlide", "BlinkThenErase", "DiscreteSteps"),
        "direction": choice("LeftToRight", "RightToLeft"), "flashCount": bounds(0, 16, "integer"),
        "flashDurationRatio": bounds(0, 4), "flashMinOpacity": bounds(0, 1), "flashTransitionRatio": bounds(0, 1),
        "featherRatio": bounds(0, 0.5), "extinguishTransitionRatio": bounds(0, 1),
        "slideAngleDeg": bounds(-360, 360), "slideDistancePx": bounds(0, 512),
    }
    effects_fields = {"participateInTextEffects": "Boolean", "syncSingingEmphasis": "Boolean"}
    effects = {field: {"type": "boolean"} for field in effects_fields}
    style_fields = {"placement": "LeadInPlacementSpecDto", "retention": "String", "shape": "LeadInShapeSpecDto",
                    "animation": "LeadInAnimationSpecDto", "appearance": "LeadInAppearanceSpecDto", "effects": "LeadInEffectPolicyDto"}
    for mode, suffix in (("request", "Input"), ("response", "")):
        dto("LeadInPlacementSpecDto", placement, placement_fields, mode)
        dto("LeadInShapeSpecDto", shape, shape_fields, mode, nullable_fields=("svgXml",), write_null=("svgXml",))
        schemas["LeadInShapeSpecDto" + suffix].update(
            allOf=shape_rules,
            description="Text需要与count等量的非空白文字，每项最多64个UTF-16代码单元。CustomSvg需要静态内联SVG，源码最多64KiB UTF-8，静态XML规则由服务校验。",
        )
        waiting = r"^(?:[+]?0*(?:[0-9]{1,7}|[1-5][0-9]{7}|60000000)|-0+)$"
        offset = r"^[+-]?0*(?:[0-9]{1,7}|10000000)$"
        if mode == "response":
            waiting = r"^(?:0|[1-9][0-9]{0,6}|[1-5][0-9]{7}|60000000)$"
            offset = r"^(?:0|-?(?:[1-9][0-9]{0,6}|10000000))$"
        dto("LeadInAnimationSpecDto", {**animation,
            "waitingTimeUs": bounded_time(waiting, 0, 60000000), "timeOffsetUs": bounded_time(offset, -10000000, 10000000)},
            animation_fields, mode)
        custom = ref("SceneTextAppearanceDto" + suffix)
        dto("LeadInAppearanceSpecDto", {"mode": choice("Auto", "Custom"), "custom": nullable(custom), "opacity": bounds(0, 1)},
            {"mode": "String", "custom": "SceneTextAppearanceDto", "opacity": "Single"}, mode,
            nullable_fields=("custom",), write_null=("custom",))
        schemas["LeadInAppearanceSpecDto" + suffix].update({
            "if": {"properties": {"mode": {"const": "Custom"}}},
            "then": {"properties": {"custom": custom}},
            "else": {"properties": {"custom": {"type": "null"}}},
        })
        dto("LeadInEffectPolicyDto", effects, effects_fields, mode)
        dto("LeadInStyleSpecDto", {
            field: choice("StayWithLine", "DismissAtStart") if field == "retention" else ref(name + suffix)
            for field, name in style_fields.items()
        }, style_fields, mode)
