"""Reviewed static-style wire unions; every narrowing is checked against CLR facts."""
import copy
import sys


def ref(name):
    return {"$ref": "#/components/schemas/" + name}


def obj(properties, required=None):
    return {"type": "object", "properties": properties,
            "required": list(properties) if required is None else required, "additionalProperties": False}


# Canonical property path, reflected positional record, CLR value type, nullable value.
# Paths, order and token support mirror LyricStyleProperty (Core) and StyleCommandJson.Properties.
CHANGES = [
    ("typography.fontFamilyName", "StyleFontFamilyChangeDto", "String", True),
    ("typography.fallbackFamilyNames", "StyleFallbackFamiliesChangeDto", "String[]", False),
    ("typography.fontSizePx", "StyleFontSizeChangeDto", "Single", False),
    ("typography.fontWeight", "StyleFontWeightChangeDto", "Int32", False),
    ("typography.isBold", "StyleBoldChangeDto", "Boolean", False),
    ("typography.isItalic", "StyleItalicChangeDto", "Boolean", False),
    ("typography.letterSpacingPx", "StyleLetterSpacingChangeDto", "Single", False),
    ("ruby.relativeScale", "StyleRubyRelativeScaleChangeDto", "Double", True),
    ("ruby.gapPx", "StyleRubyGapChangeDto", "Double", True),
    ("unsung.fill", "StyleUnsungFillChangeDto", "StyleMaterialDto", False),
    ("sung.fill", "StyleSungFillChangeDto", "StyleMaterialDto", False),
    ("unsung.strokes", "StyleUnsungStrokesChangeDto", "StyleStrokeDto[]", False),
    ("sung.strokes", "StyleSungStrokesChangeDto", "StyleSungStrokesDto", False),
    ("unsung.shadow", "StyleUnsungShadowChangeDto", "StyleShadowDto", True),
    ("unsung.shadow.color", "StyleUnsungShadowColorChangeDto", "StyleColorDto", False),
    ("unsung.shadow.colorExpression", "StyleUnsungShadowColorExpressionChangeDto", "String", True),
    ("unsung.shadow.gradient", "StyleUnsungShadowGradientChangeDto", "StyleGradientDto", True),
    ("unsung.shadow.opacity", "StyleUnsungShadowOpacityChangeDto", "Single", False),
    ("unsung.shadow.angleDegrees", "StyleUnsungShadowAngleChangeDto", "Double", False),
    ("unsung.shadow.distancePx", "StyleUnsungShadowDistanceChangeDto", "Single", False),
    ("unsung.shadow.blurRadiusPx", "StyleUnsungShadowBlurChangeDto", "Single", False),
    ("unsung.shadow.spreadPx", "StyleUnsungShadowSpreadChangeDto", "Single", False),
    ("sung.shadow", "StyleSungShadowChangeDto", "StyleSungShadowDto", False),
    ("sung.shadow.color", "StyleSungShadowColorChangeDto", "StyleColorDto", False),
    ("sung.shadow.colorExpression", "StyleSungShadowColorExpressionChangeDto", "String", True),
    ("sung.shadow.gradient", "StyleSungShadowGradientChangeDto", "StyleGradientDto", True),
    ("sung.shadow.opacity", "StyleSungShadowOpacityChangeDto", "Single", False),
    ("sung.shadow.angleDegrees", "StyleSungShadowAngleChangeDto", "Double", False),
    ("sung.shadow.distancePx", "StyleSungShadowDistanceChangeDto", "Single", False),
    ("sung.shadow.blurRadiusPx", "StyleSungShadowBlurChangeDto", "Single", False),
    ("sung.shadow.spreadPx", "StyleSungShadowSpreadChangeDto", "Single", False),
    ("unsung.glow", "StyleUnsungGlowChangeDto", "StyleGlowDto", True),
    ("unsung.glow.color", "StyleUnsungGlowColorChangeDto", "StyleColorDto", False),
    ("unsung.glow.colorExpression", "StyleUnsungGlowColorExpressionChangeDto", "String", True),
    ("unsung.glow.opacity", "StyleUnsungGlowOpacityChangeDto", "Single", False),
    ("unsung.glow.blurRadiusPx", "StyleUnsungGlowBlurChangeDto", "Single", False),
    ("unsung.glow.spreadPx", "StyleUnsungGlowSpreadChangeDto", "Single", False),
    ("sung.glow", "StyleSungGlowChangeDto", "StyleSungGlowDto", False),
    ("sung.glow.color", "StyleSungGlowColorChangeDto", "StyleColorDto", False),
    ("sung.glow.colorExpression", "StyleSungGlowColorExpressionChangeDto", "String", True),
    ("sung.glow.opacity", "StyleSungGlowOpacityChangeDto", "Single", False),
    ("sung.glow.blurRadiusPx", "StyleSungGlowBlurChangeDto", "Single", False),
    ("sung.glow.spreadPx", "StyleSungGlowSpreadChangeDto", "Single", False),
    ("wipe.featherRatio", "StyleWipeFeatherChangeDto", "Double", False),
    ("wipe.highlight", "StyleWipeHighlightChangeDto", "StyleWipeHighlightDto", True),
    ("wipe.highlight.color", "StyleWipeHighlightColorChangeDto", "StyleColorDto", False),
    ("wipe.highlight.colorExpression", "StyleWipeHighlightColorExpressionChangeDto", "String", True),
    ("wipe.highlight.widthRatio", "StyleWipeHighlightWidthChangeDto", "Double", False),
    ("wipe.highlight.opacity", "StyleWipeHighlightOpacityChangeDto", "Single", False),
    ("wipe.highlight.blend", "StyleWipeHighlightBlendChangeDto", "StyleWipeHighlightBlend", False),
    ("verticalCenterRatio", "StyleVerticalCenterChangeDto", "Double", False),
    ("horizontalAlignment", "StyleAlignmentChangeDto", "StyleHorizontalAlignment", False),
    ("opacity", "StyleOpacityChangeDto", "Single", False),
    ("scale", "StyleScaleChangeDto", "Single", False),
]
WIRE_PROPERTIES = [p for p, *_ in CHANGES]
PROPERTIES = [p for p in WIRE_PROPERTIES if not p.endswith(".colorExpression")]
TOKEN_PROPERTIES = [p for p in PROPERTIES if not p.startswith("typography.")
                    and p not in ("verticalCenterRatio", "horizontalAlignment", "scale")]
# Whole members whose leaves cannot be written in the same batch.
PARENTS = ("unsung.shadow", "sung.shadow", "unsung.glow", "sung.glow", "wipe.highlight")
MAX_STROKES = 4
ENUMS = {
    "StyleGradientKind": ["linear", "radial"],
    "StyleGradientCoordinateSpace": ["canvas", "line", "glyph"],
    "StyleGradientColorSpace": ["linearRgb", "hsv", "oklch"],
    "StyleGradientHuePath": ["shorter", "longer", "increasing", "decreasing"],
    "StyleStrokeJoin": ["miter", "round", "bevel"],
    "StyleHorizontalAlignment": ["left", "center", "right"],
    "StyleFollowKind": ["follow", "set"],
    "StyleWipeHighlightBlend": ["normal", "screen", "add"],
}
TOKEN_WIRE_PROPERTIES = TOKEN_PROPERTIES + [p for p in WIRE_PROPERTIES if p.endswith(".colorExpression")]
EXPRESSION = {"type": "string", "minLength": 1, "maxLength": 2048, "pattern": r"\S", "x-max-utf16-code-units": 2048}
assert len(WIRE_PROPERTIES) == 54 and len(PROPERTIES) == 49 and len(TOKEN_PROPERTIES) == 39
TARGETS = [("project", "ProjectStyleTargetDto", []), ("branch", "BranchStyleTargetDto", ["branchId"]),
           ("node", "NodeStyleTargetDto", ["nodeId"]),
           ("clip", "ClipStyleTargetDto", ["branchId", "clipId"]),
           ("line", "LineStyleTargetDto", ["branchId", "lineId"]),
           ("token", "TokenStyleTargetDto", ["branchId", "lineId", "tokenId"])]


def audit(metadata, name, fields, *, base=None, nullable=(), optional=()):
    actual = metadata[name]
    if actual.get("kind") != "record" or actual.get("baseType") != base:
        raise ValueError(f"Unreviewed static style base: {name}")
    properties = {p["name"]: p for p in actual["properties"]}
    if {n: p["type"] for n, p in properties.items()} != fields:
        raise ValueError(f"Unreviewed static style fields/types: {name}")
    for field, prop in properties.items():
        if prop["nullable"] != (field in nullable) or prop["optional"] != (field in optional):
            raise ValueError(f"Unreviewed static style presence/nullability: {name}.{field}")
    return actual


def style_query_parameters():
    return [
        {"name": "expectedRevision", "in": "query", "required": True,
         "schema": {"type": "string", "pattern": r"^[0-9]+$", "x-int64-string": True},
         "description": "精确当前Int64修订，必须唯一；不匹配409。"},
        *[{"name": key, "in": "query", "required": False,
         "schema": {"type": "string", "enum": [kind for kind, _, _ in TARGETS]}} for key in ("targetKind", "kind")],
        *[{"name": field, "in": "query", "schema": {"type": "string", "minLength": 1, "pattern": r"\S"},
           "description": "必须按kind完整提供且唯一；Core稳定ID原值，不trim或新增128字符上限。"}
          for field in ("branchId", "lineId", "tokenId", "clipId", "nodeId")],
    ]


def strokes_array(item, *, response):
    """Ordered stroke layers, innermost first; package identity only on layer 0."""
    value = {"type": "array", "maxItems": MAX_STROKES, "items": copy.deepcopy(item),
             "description": "从内到外至多4层；空数组表示无描边。"}
    if response or item.get("$ref", "").endswith("/StyleStrokeDtoInput"):
        value["items"] = {"allOf": [copy.deepcopy(item), {"properties": {"material": {"not": {
            "properties": {"kind": {"const": "package"}}, "required": ["kind"]}}}}]}
        value["prefixItems"] = [copy.deepcopy(item)]
        value["description"] += "包材质只允许位于第0层。"
    return value


def followable(value, *, response, null_only=False):
    """Sung member: follow the unsung side, or carry an explicit value."""
    follow = obj({"kind": {"type": "string", "const": "follow"}})
    explicit = obj({"kind": {"type": "string", "const": "set"}, "value": {"type": "null"} if null_only else copy.deepcopy(value)})
    return {"oneOf": [follow, explicit],
            "description": "follow只写kind并跟随未唱一侧；set必须写value。" + ("原始local投影的非null显式值按实际存在叶属性展开，此处只出现null。" if null_only else "")}


def extend_static_style_schemas(schemas, metadata, schema_for, command_variants):
    def typed(name, fields, *, nullable=(), optional=(), modes=("response", "request")):
        audit(metadata, name, fields, nullable=nullable, optional=optional)
        for mode in modes:
            component = schema_for(name, mode)["$ref"].split("/")[-1]
            generated = schemas[component]
            # Complete canonical DTOs retain their semantic nulls on both reads and writes.
            properties = {}
            for field, clr in fields.items():
                value = schema_for(clr, mode)
                if clr == "StyleStrokeDto[]":
                    value = strokes_array(value["items"], response=mode == "response")
                if field in ("stopsExpression", "colorExpression"):
                    value = copy.deepcopy(EXPRESSION)
                if field in nullable and (mode == "request" or field not in optional):
                    value = {"anyOf": [value, {"type": "null"}]}
                properties[field] = value
            schemas[component] = {**obj(properties, [field for field in properties if field not in optional]), "x-clr-type": generated["x-clr-type"]}

    for name, values in ENUMS.items():
        if metadata[name] != {"kind": "enum", "values": values}:
            raise ValueError(f"Unreviewed static style enum: {name}")
        schema_for(name)
    typed("StyleColorDto", {"red": "Byte", "green": "Byte", "blue": "Byte", "alpha": "Byte"})
    typed("StyleGradientStopDto", {"offset": "Double", "color": "StyleColorDto"})
    typed("StyleGradientDto", {"kind": "StyleGradientKind", "angleDegrees": "Double", "centerX": "Double", "centerY": "Double",
          "radiusX": "Double", "radiusY": "Double", "coordinateSpace": "StyleGradientCoordinateSpace",
          "colorSpace": "StyleGradientColorSpace", "huePath": "StyleGradientHuePath", "stops": "StyleGradientStopDto[]", "stopsExpression": "String"}, nullable=("stopsExpression",), optional=("stopsExpression",))
    typed("StyleStrokeDto", {"material": "StyleMaterialDto", "widthPx": "Single", "join": "StyleStrokeJoin"})
    typed("StyleShadowDto", {"color": "StyleColorDto", "opacity": "Single", "angleDegrees": "Double",
          "distancePx": "Single", "blurRadiusPx": "Single", "spreadPx": "Single", "gradient": "StyleGradientDto", "colorExpression": "String"},
          nullable=("gradient", "colorExpression"), optional=("colorExpression",))
    typed("StyleGlowDto", {"color": "StyleColorDto", "opacity": "Single", "blurRadiusPx": "Single", "spreadPx": "Single", "colorExpression": "String"},
          nullable=("colorExpression",), optional=("colorExpression",))
    typed("StyleWipeHighlightDto", {"color": "StyleColorDto", "widthRatio": "Double", "opacity": "Single", "blend": "StyleWipeHighlightBlend", "colorExpression": "String"},
          nullable=("colorExpression",), optional=("colorExpression",))
    typed("StyleWipeDto", {"featherRatio": "Double", "highlight": "StyleWipeHighlightDto"}, nullable=("highlight",))
    for name, clr in (("StyleSungStrokesDto", "StyleStrokeDto[]"), ("StyleSungShadowDto", "StyleShadowDto"), ("StyleSungGlowDto", "StyleGlowDto")):
        audit(metadata, name, {"kind": "StyleFollowKind", "value": clr}, nullable=("value",), optional=("value",))
        for mode in ("response", "request"):
            component = schema_for(name, mode)["$ref"].split("/")[-1]
            value = schema_for(clr, mode)
            value = strokes_array(value["items"], response=mode == "response") if clr.endswith("[]") else {"anyOf": [value, {"type": "null"}]}
            schemas[component] = {**followable(value, response=mode == "response"), "x-clr-type": "MakoKaraGenerator.Backend.Contracts." + name}
    typed("StyleAppearanceDto", {"fill": "StyleMaterialDto", "strokes": "StyleStrokeDto[]", "shadow": "StyleShadowDto", "glow": "StyleGlowDto"},
          nullable=("shadow", "glow"))
    typed("StyleSungAppearanceDto", {"fill": "StyleMaterialDto", "strokes": "StyleSungStrokesDto", "shadow": "StyleSungShadowDto", "glow": "StyleSungGlowDto"})
    typed("StyleTypographyDto", {"fontFamilyName": "String", "fallbackFamilyNames": "String[]", "fontSizePx": "Single",
          "fontWeight": "Int32", "isBold": "Boolean", "isItalic": "Boolean", "letterSpacingPx": "Single"}, nullable=("fontFamilyName",), modes=("response",))
    typed("StyleRubyDto", {"relativeScale": "Double", "gapPx": "Double"}, nullable=("relativeScale", "gapPx"))
    typed("CanonicalStyleDto", {"typography": "StyleTypographyDto", "unsung": "StyleAppearanceDto", "sung": "StyleSungAppearanceDto",
          "wipe": "StyleWipeDto", "verticalCenterRatio": "Double", "horizontalAlignment": "StyleHorizontalAlignment",
          "opacity": "Single", "scale": "Single", "ruby": "StyleRubyDto"}, modes=("response",))
    for suffix in ("", "Input"):
        schemas["StyleAppearanceDto" + suffix]["description"] = "未唱一侧的完整外观：填充、描边列表、阴影与辉光（null关闭）。"
        schemas["StyleSungAppearanceDto" + suffix]["description"] = "已唱一侧：填充独立；描边、阴影、辉光可跟随未唱一侧或显式设置。"
    schemas["CanonicalStyleDto"]["description"] = "完整两态样式：字形、未唱/已唱外观、扫字样式与布局。"
    schemas["StylePropertyPath"] = {"type": "string", "enum": PROPERTIES,
        "description": "模板属性、固定预设快照和解析来源使用的 49 个持久属性。"}
    schemas["StyleWirePropertyPath"] = {"type": "string", "enum": WIRE_PROPERTIES,
        "description": "styles.patch/restore 和局部样式使用的 54 条路径。表达式与同一效果的静态 color 共享持久属性。"}

    audit(metadata, "StyleTargetDto", {"kind": "String"})
    for kind, name, fields in TARGETS:
        audit(metadata, name, {"kind": "String", **{f: "String" for f in fields}}, base="StyleTargetDto")
        for suffix in ("", "Input"):
            schemas[name + suffix] = {**obj({"kind": {"type": "string", "const": kind}, **{
                f: {"type": "string", "minLength": 1, "pattern": r"\S"} for f in fields}}),
                "x-clr-type": "MakoKaraGenerator.Backend.Contracts." + name}
    for suffix in ("", "Input"):
        schemas["StyleTargetDto" + suffix] = {"oneOf": [ref(name + suffix) for _, name, _ in TARGETS]}

    audit(metadata, "StyleMaterialDto", {"kind": "String"})
    materials = [("SolidStyleMaterialDto", "solid", {"color": "StyleColorDto"}),
                 ("GradientStyleMaterialDto", "gradient", {"gradient": "StyleGradientDto"}),
                 ("ExpressionStyleMaterialDto", "expression", {"expression": "String"}),
                 ("PackageStyleMaterialDto", "package", {"packageId": "String", "revision": "String", "exportId": "String"})]
    for name, kind, fields in materials:
        audit(metadata, name, {"kind": "String", **fields, **({"parametersJson": "String"} if kind == "package" else {})}, base="StyleMaterialDto", nullable=("parametersJson",) if kind == "package" else (), optional=("parametersJson",) if kind == "package" else ())
        for mode, suffix in (("response", ""), ("request", "Input")):
            schema = obj({"kind": {"type": "string", "const": kind}, **{field: schema_for(clr, mode) for field, clr in fields.items()}})
            schema["x-clr-type"] = "MakoKaraGenerator.Backend.Contracts." + name
            if kind == "expression":
                schema["properties"]["expression"] = copy.deepcopy(EXPRESSION)
            if kind == "package":
                schema["properties"]["parametersJson"] = {"type": "string", "contentMediaType": "application/json", "contentSchema": {"type": "object"}}
                schema["required"].append("parametersJson")
                schema["description"] = "工程注册的固定包、材质导出和完整参数对象文本，按填充或最内层描边校验。"
            schemas[name + suffix] = schema
    schemas["StyleMaterialDto"] = {"oneOf": [ref(name) for name, _, _ in materials]}
    schemas["StyleMaterialDtoInput"] = {"oneOf": [ref(name + "Input") for name, _, _ in materials]}

    # Canonical validation is shared; input-only admission limits must not reject legacy reads.
    for suffix in ("", "Input"):
        # Ruby values use finite Skia float coordinates although the wire uses double.
        ruby = schemas["StyleRubyDto" + suffix]["properties"]
        ruby["relativeScale"]["anyOf"][0].update(exclusiveMinimum=0, maximum=3.4028234663852886e38)
        ruby["gapPx"]["anyOf"][0].update(minimum=0, maximum=3.4028234663852886e38)
        schemas["StyleGradientStopDto" + suffix]["properties"]["offset"].update(minimum=0, maximum=1)
        gradient = schemas["StyleGradientDto" + suffix]
        gradient["allOf"] = [{"if": {"properties": {"kind": {"const": "radial"}}, "required": ["kind"]},
            "then": {"properties": {"centerX": {"minimum": 0, "maximum": 1}, "centerY": {"minimum": 0, "maximum": 1},
                                    "radiusX": {"exclusiveMinimum": 0}, "radiusY": {"exclusiveMinimum": 0}}}}]
        gradient["allOf"].append({
            "if": {"required": ["stopsExpression"], "properties": {"stopsExpression": {"type": "string"}}},
            "then": {"properties": {"stops": {"maxItems": 0}}},
            "else": {"required": ["stops"], "properties": {"stops": {"minItems": 2}}},
        })
        if suffix:
            gradient["required"].remove("stops")
        gradient["description"] = "静态色标须非降序且首0尾1，允许相等offset；色标表达式与非空静态色标互斥。读取表达式渐变时 stops 为空数组。坐标系 canvas/line/glyph。"
        for name, bounds in (("StyleTypographyDto", {"fontSizePx": {"exclusiveMinimum": 0}, "fontWeight": {"minimum": 100, "maximum": 900}}),
                             ("StyleStrokeDto", {"widthPx": {"minimum": 0}}),
                             ("StyleShadowDto", {"opacity": {"minimum": 0, "maximum": 1}, "distancePx": {"minimum": 0}, "blurRadiusPx": {"minimum": 0}, "spreadPx": {"minimum": 0}}),
                             ("StyleGlowDto", {"opacity": {"minimum": 0, "maximum": 1}, "blurRadiusPx": {"minimum": 0}, "spreadPx": {"minimum": 0}}),
                             ("StyleWipeHighlightDto", {"widthRatio": {"exclusiveMinimum": 0, "maximum": 2}, "opacity": {"minimum": 0, "maximum": 1}}),
                             ("StyleWipeDto", {"featherRatio": {"minimum": 0, "maximum": 2}}),
                             ("CanonicalStyleDto", {"verticalCenterRatio": {"minimum": 0, "maximum": 1}, "opacity": {"minimum": 0, "maximum": 1}, "scale": {"exclusiveMinimum": 0}})):
            for field, limits in bounds.items():
                if name + suffix in schemas:
                    schemas[name + suffix]["properties"][field].update(limits)
    schemas["StyleGradientDtoInput"]["properties"]["stops"]["maxItems"] = 256
    font = {"type": "string", "maxLength": 256, "x-max-utf16-code-units": 256,
            "description": "新名称最多256 UTF-16 code units；JSON Schema maxLength仅提供必要的code-point上限。"}

    # Property-level numeric constraints also apply when canonical objects are not sent.
    limits = {"typography.fontSizePx": {"exclusiveMinimum": 0}, "typography.fontWeight": {"minimum": 100, "maximum": 900},
              "ruby.relativeScale": {"exclusiveMinimum": 0, "maximum": 3.4028234663852886e38},
              "ruby.gapPx": {"minimum": 0, "maximum": 3.4028234663852886e38},
              "wipe.featherRatio": {"minimum": 0, "maximum": 2}, "wipe.highlight.widthRatio": {"exclusiveMinimum": 0, "maximum": 2},
              "wipe.highlight.opacity": {"minimum": 0, "maximum": 1},
              "verticalCenterRatio": {"minimum": 0, "maximum": 1}, "opacity": {"minimum": 0, "maximum": 1}, "scale": {"exclusiveMinimum": 0}}
    for side in ("unsung", "sung"):
        limits.update({side + ".shadow.opacity": {"minimum": 0, "maximum": 1}, side + ".shadow.distancePx": {"minimum": 0},
                       side + ".shadow.blurRadiusPx": {"minimum": 0}, side + ".shadow.spreadPx": {"minimum": 0},
                       side + ".glow.opacity": {"minimum": 0, "maximum": 1},
                       side + ".glow.blurRadiusPx": {"minimum": 0}, side + ".glow.spreadPx": {"minimum": 0}})
    audit(metadata, "StyleChangeDto", {"property": "String"})
    for property_name, name, clr, nullable in CHANGES:
        audit(metadata, name, {"property": "String", "value": clr}, base="StyleChangeDto", nullable=("value",) if nullable else ())
        for mode, suffix in (("response", ""), ("request", "Input")):
            value = schema_for(clr, mode)
            if clr == "StyleStrokeDto[]":
                value = strokes_array(value["items"], response=mode == "response")
            value.update(limits.get(property_name, {}))
            if mode == "request" and property_name == "typography.fontFamilyName":
                value = copy.deepcopy(font)
            if mode == "request" and property_name == "typography.fallbackFamilyNames":
                value.update(maxItems=32, uniqueItems=True, items={**copy.deepcopy(font), "minLength": 1, "pattern": r"\S"})
            if property_name.endswith(".colorExpression"):
                value = copy.deepcopy(EXPRESSION)
            if nullable:
                value = {"anyOf": [value, {"type": "null"}]}
            if mode == "response" and property_name in ("unsung.shadow", "unsung.glow", "wipe.highlight"):
                value = {"type": "null", "description": "原始local投影仅用whole null关闭效果；非null部分效果按实际存在叶属性展开。"}
            if mode == "response" and property_name in ("sung.shadow", "sung.glow"):
                value = followable(None, response=True, null_only=True)
            schemas[name + suffix] = {**obj({"property": {"type": "string", "const": property_name}, "value": value}),
                                     "x-clr-type": "MakoKaraGenerator.Backend.Contracts." + name}
    for suffix in ("", "Input"):
        schemas["StyleChangeDto" + suffix] = {"oneOf": [ref(name + suffix) for _, name, _, _ in CHANGES]}
    schemas["StyleTokenChangeInput"] = {"oneOf": [ref(name + "Input") for prop, name, _, _ in CHANGES if prop in TOKEN_WIRE_PROPERTIES]}

    base_properties = {p["name"]: p["type"] for p in metadata["ProjectCommandDto"]["properties"]}
    for typ, name, extra in (("styles.patch", "PatchStylesCommandDto", {"targets": "StyleTargetDto[]", "changes": "StyleChangeDto[]"}),
                             ("styles.restore", "RestoreStylesCommandDto", {"targets": "StyleTargetDto[]", "properties": "String[]"})):
        audit(metadata, name, {**base_properties, **extra}, base="ProjectCommandDto",
              nullable=("target", "startUs", "endUs", "analysisJobId"), optional=("target", "startUs", "endUs", "analysisJobId"))
        target_kinds = [(kind, target) for kind, target, _ in TARGETS]
        targets = {"oneOf": [{"type": "array", "minItems": 1, "maxItems": 1 if kind == "project" else 1000,
                              "uniqueItems": True, "items": ref(target + "Input")} for kind, target in target_kinds]}
        member = "changes" if typ == "styles.patch" else "properties"
        values = {"type": "array", "minItems": 1, "maxItems": len(CHANGES),
                  "items": ref("StyleChangeDtoInput") if member == "changes" else ref("StyleWirePropertyPath")}
        if member == "properties":
            values["uniqueItems"] = True
        else:
            values["allOf"] = [{"contains": {"properties": {"property": {"const": prop}}, "required": ["property"]},
                                "minContains": 0, "maxContains": 1} for prop, *_ in CHANGES]
        # Parent/child conflicts are schema-expressible even though array item order is free.
        def selected(condition):
            return {"properties": {"property": condition}, "required": ["property"]} if member == "changes" else condition

        for parent in PARENTS:
            values.setdefault("allOf", []).append({"contains": selected({"enum": [parent + ".color", parent + ".colorExpression"]}),
                                                   "minContains": 0, "maxContains": 1})
            values.setdefault("allOf", []).append({"not": {"allOf": [
                {"contains": selected({"const": parent})}, {"contains": selected({"enum": [p for p, *_ in CHANGES if p.startswith(parent + ".")]})}]}})
        schema = obj({"type": {"type": "string", "const": typ}, "targets": targets, member: values})
        schema["allOf"] = [{"if": {"properties": {"targets": {"contains": {"properties": {"kind": {"const": "token"}}, "required": ["kind"]}}}, "required": ["targets"]},
            "then": {"properties": {member: {"items": ref("StyleTokenChangeInput") if member == "changes" else {"enum": TOKEN_WIRE_PROPERTIES}}}}}]
        schema["x-clr-type"] = "MakoKaraGenerator.Backend.Contracts." + name
        schema["x-style-editing-limits"] = {"maxIntentBytes": 65536, "maxTargets": 1000, "maxFontUtf16CodeUnits": 256,
            "maxFallbacks": 32, "maxGradientStops": 256, "maxExpressionUtf16CodeUnits": 2048, "maxStrokes": MAX_STROKES, "maxExpandedNewValueBytes": 16777216,
            "maxReadBytes": 1048576, "maxReadItems": 20000,
            "description": "64KiB按完整command DTO canonical JSON计，不含request metadata；patch的完整canonical changes数组字节数×目标数最多16MiB，restore无新增值展开。每个真实改变目标完整GET投影1MiB/20000项且累计16MiB，no-op不复制旧大投影。不是总heap/耗时保证；完整候选及实际回执提交前校验，整批失败不改工程。"}
        schemas[name + "Input"] = schema
        command_variants.append(ref(name + "Input"))

    typed("StyleCommandResultDto", {"changedTargetCount": "Int32"}, modes=("response",))
    schemas["StyleCommandResultDto"]["properties"]["changedTargetCount"].update(minimum=0, maximum=1000)
    style_result = next((p for p in metadata["ProjectCommandResponse"]["properties"] if p["name"] == "styleResult"), {})
    if style_result.get("type") != "StyleCommandResultDto" or not all(style_result.get(key) for key in ("nullable", "optional", "omitNull")):
        raise ValueError("Unreviewed or missing style result response binding")
    schemas["ProjectCommandResponse"]["properties"]["styleResult"]["description"] = "仅styles.patch/restore提供实际changedTargetCount；no-op为0，旧33命令省略。"
    response_fields = {"projectSessionId": "String", "projectRevision": "String", "target": "StyleTargetDto", "baseline": "CanonicalStyleDto",
                       "local": "StyleChangeDto[]", "staticHierarchy": "CanonicalStyleDto", "hasPresetApplications": "Boolean", "resolution": "String", "protocolVersion": "String"}
    audit(metadata, "ProjectStyleResponse", response_fields, optional=("resolution", "protocolVersion"))
    schemas["ProjectStyleResponse"] = {**obj({field: schema_for(clr) for field, clr in response_fields.items()}),
        "x-clr-type": "MakoKaraGenerator.Backend.Contracts.ProjectStyleResponse",
        "description": "baseline完整基线、local仅本层原始存在字段（显式null保留，按属性路径规范顺序）、staticHierarchy按目标静态继承。"}
    schemas["ProjectStyleResponse"]["properties"]["resolution"]["const"] = "staticHierarchy"
    schemas["ProjectStyleResponse"]["properties"]["local"]["maxItems"] = len(CHANGES)
    # Format is advisory to most JSON Schema validators. Enforce representable finite CLR ranges
    # only inside the reviewed style components.
    style_components = {"ProjectStyleResponse", "CanonicalStyleDto", "StyleTokenChangeInput"}
    style_components.update(name + suffix for name in metadata if name.startswith(("Style", "SolidStyle", "GradientStyle", "PackageStyle"))
                            or name.endswith("StyleTargetDto") for suffix in ("", "Input"))
    def finite_numbers(node):
        if isinstance(node, dict):
            if node.get("type") == "number" and node.get("format") in ("float", "double"):
                bound = 3.4028234663852886e38 if node["format"] == "float" else sys.float_info.max
                node.setdefault("minimum", -bound)
                node.setdefault("maximum", bound)
            for child in node.values():
                finite_numbers(child)
        elif isinstance(node, list):
            for child in node:
                finite_numbers(child)
    # Set intersection iteration is hash-randomized between Python processes;
    # keep the generated OpenAPI byte-stable so the default drift check is
    # meaningful and reproducible.
    for name in sorted(style_components & schemas.keys()):
        finite_numbers(schemas[name])
