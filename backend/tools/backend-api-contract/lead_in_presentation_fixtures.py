"""Inline lead-in style fixtures for schema v36 / HTTP contract 1.63.0."""
import copy

PREFIX = "lead-in-presentation-"


def volume_bars_style():
    """The complete wire value of LeadInStyleSpec.VolumeBars."""
    return dict(
        placement=dict(position="InlinePrefix", gapMode="Auto", gapPx=10, offsetXPx=0, offsetYPx=0),
        retention="StayWithLine",
        shape=dict(kind="VolumeBars", count=4, sizeMode="Auto", sizeRatio=.72, fixedSizePx=48, spacingRatio=.22,
                   heightRatio=3, columnWidthRatio=.24, verticalAlign="Center", cornerRadiusRatio=.38,
                   markTexts=[], svgXml=None, svgColorMode="SilhouetteStyle"),
        animation=dict(mode="BlinkThenStepFill", direction="LeftToRight", flashCount=3, flashDurationRatio=1,
                       flashMinOpacity=0, flashTransitionRatio=.67, featherRatio=.06, extinguishTransitionRatio=.67,
                       slideAngleDeg=0, slideDistancePx=18, waitingTimeUs="0", timeOffsetUs="0"),
        appearance=dict(mode="Auto", custom=None, opacity=1),
        effects=dict(participateInTextEffects=True, syncSingingEmphasis=False),
    )


def custom_scene_appearance():
    fill = dict(kind="solid", color=dict(red=240, green=220, blue=255, alpha=255))
    return dict(
        typography=dict(fontFamilyName=None, fallbackFamilyNames=[], fontSizePx=32, fontWeight=400,
                        isBold=False, isItalic=False, letterSpacingPx=0),
        pending=dict(fill=fill, strokes=[], shadow=None, glow=None),
        elapsed=dict(fill=fill, strokes=dict(kind="follow"), shadow=dict(kind="follow"), glow=dict(kind="follow")),
        opacity=.85,
    )


def fixtures():
    out = []

    def add(name, schema, value, valid=True):
        out.append(dict(name=PREFIX + name, schema=schema, value=copy.deepcopy(value), valid=valid))

    volume = volume_bars_style()
    dots = {**volume, "placement": {**volume["placement"], "position": "AboveStart"}, "retention": "DismissAtStart",
            "shape": {**volume["shape"], "kind": "Circle"},
            "animation": {**volume["animation"], "mode": "ExtinguishFade", "direction": "RightToLeft"}}
    stars = {**dots, "shape": {**dots["shape"], "kind": "Star", "count": 3},
             "animation": {**dots["animation"], "mode": "ExtinguishSlide"}}
    countdown = {**volume, "retention": "DismissAtStart",
                 "shape": {**volume["shape"], "kind": "Text", "count": 3, "markTexts": ["3", "2", "1"]},
                 "animation": {**volume["animation"], "mode": "ExtinguishFade"}}
    appearance = custom_scene_appearance()
    custom = {**stars, "appearance": dict(mode="Custom", custom=appearance, opacity=.75),
              "placement": dict(position="AboveCenter", gapMode="FixedPx", gapPx=16, offsetXPx=-6, offsetYPx=10),
              "effects": dict(participateInTextEffects=False, syncSingingEmphasis=True)}
    svg_xml = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>'
    svg = {**volume, "shape": {**volume["shape"], "kind": "CustomSvg", "sizeMode": "FixedPx",
                               "svgXml": svg_xml, "svgColorMode": "OriginalColor"}}

    command = dict(type="orchestration.setProgramLeadInStyle", branchId="branch", style=volume)
    schema = "SetProgramLeadInStyleCommandDtoInput"
    for name, style in (("volume-bars", volume), ("above-dots", dots), ("above-stars", stars),
                        ("inline-countdown-text", countdown), ("custom-appearance", custom), ("custom-svg", svg)):
        add("program-" + name, schema, {**command, "style": style})
        add("projection-" + name, "LeadInStyleSpecDto", style)
    meta = dict(expectedRevision="0", requestId="lead-in-presentation-fixture", hostInstanceId="host",
                validUntilUtc="2026-12-05T12:00:00Z")
    add("program-command-union", "ProjectCommandDtoInput", command)
    add("program-edit-union", "ProjectEditDtoInput", command)
    add("program-envelope", "ProjectCommandRequest", {**meta, "command": command})
    add("program-null-style", schema, {**command, "style": None}, False)
    for field in command:
        add("program-missing-" + field, schema, {key: value for key, value in command.items() if key != field}, False)
    for field in ("unknown", "target", "startUs", "endUs", "analysisJobId"):
        add("program-extra-" + field, schema, {**command, field: None}, False)

    for kind in ("VolumeBars", "Circle", "RoundedRect", "Capsule", "Diamond", "Star", "MusicNote"):
        add("shape-" + kind, "LeadInShapeSpecDtoInput", {**volume["shape"], "kind": kind})
    for mode in ("BlinkThenStepFill", "BlinkThenWipeFill", "ExtinguishFade", "ExtinguishSlide", "BlinkThenErase", "DiscreteSteps"):
        add("animation-" + mode, "LeadInAnimationSpecDtoInput", {**volume["animation"], "mode": mode})
    for name, waiting, offset in (("upper", "+060000000", "10000000"), ("lower", "-000", "-010000000")):
        add("animation-time-" + name, "LeadInAnimationSpecDtoInput",
            {**volume["animation"], "waitingTimeUs": waiting, "timeOffsetUs": offset})

    for component, dto, changes in (
        ("placement", "LeadInPlacementSpecDto", dict(position="Inline", gapMode="auto", gapPx=513, offsetXPx=-2001, offsetYPx=2001)),
        ("shape", "LeadInShapeSpecDto", dict(kind="SteppedBars", count=17, sizeMode="Relative", sizeRatio=.14, fixedSizePx=3,
             spacingRatio=-1, heightRatio=6.01, columnWidthRatio=.07, verticalAlign="Middle", cornerRadiusRatio=.51,
             markTexts=["3"], svgXml="<svg/>", svgColorMode="Original")),
        ("animation", "LeadInAnimationSpecDto", dict(mode="Blink", direction="Reverse", flashCount=17, flashDurationRatio=4.01,
             flashMinOpacity=-.01, flashTransitionRatio=1.01, featherRatio=.51, extinguishTransitionRatio=1.01,
             slideAngleDeg=361, slideDistancePx=513, waitingTimeUs="60000001", timeOffsetUs="-10000001")),
        ("appearance", "LeadInAppearanceSpecDto", dict(mode="custom", custom=appearance, opacity=1.01)),
        ("effects", "LeadInEffectPolicyDto", dict(participateInTextEffects=1, syncSingingEmphasis="false")),
    ):
        part = volume[component]
        for field, value in changes.items():
            add(component + "-invalid-" + field, dto + "Input", {**part, field: value}, False)
        for field in part:
            add(component + "-missing-" + field, dto + "Input", {key: value for key, value in part.items() if key != field}, False)
        add(component + "-unknown", dto + "Input", {**part, "unknown": None}, False)
    for field in volume:
        add("style-missing-" + field, "LeadInStyleSpecDtoInput",
            {key: value for key, value in volume.items() if key != field}, False)
    add("style-invalid-retention", "LeadInStyleSpecDtoInput", {**volume, "retention": "Keep"}, False)
    for name, xml in (("null", None), ("blank", " \t"), ("over", "x" * 65537)):
        add("svg-invalid-" + name, "LeadInShapeSpecDtoInput", {**svg["shape"], "svgXml": xml}, False)
    for name, texts in (("wrong-count", ["3"]), ("blank", ["3", " ", "1"]), ("long", ["3", "x" * 65, "1"])):
        add("text-invalid-" + name, "LeadInShapeSpecDtoInput", {**countdown["shape"], "markTexts": texts}, False)
    add("custom-null", "LeadInAppearanceSpecDtoInput", dict(mode="Custom", custom=None, opacity=1), False)
    return out
