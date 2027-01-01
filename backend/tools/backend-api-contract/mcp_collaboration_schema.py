"""Project-scoped GUI grants and review. The MCP protocol itself is outside /api/v1."""

FILM_MIMES = ["video/mp4", "video/webm"]


def review_media_response(op):
    op["parameters"].append({"name": "Range", "in": "header", "schema": {"type": "string"},
                             "description": "只允许单段 bytes 区间。"})
    content = {mime: {"schema": {"type": "string", "format": "binary"}} for mime in FILM_MIMES}
    headers = {"Content-Range": {"schema": {"type": "string"}}}
    op["responses"]["206"] = {"description": "单段审片字节。", "headers": headers, "content": content}
    op["responses"]["416"] = {"description": "无效或多段区间，无正文。", "headers": headers}
    return {"description": "完整审片成片，始终需要 GUI 认证。", "content": content}


def _has(*names):
    """Require non-null values, including on DTOs where explicit null means omitted."""
    return {"required": list(names), "properties": {name: {"not": {"type": "null"}} for name in names}}


def _grants(schemas):
    grant = schemas["McpGrantDto"]
    fields = grant["properties"]
    if set(fields) != {"grantId", "projectSessionId", "allowEdit", "attached", "expiresAtUtc", "checkpointCount",
                       "paused", "lastEditRevision", "local", "allowLibrary", "allowSave", "allowNetwork", "endpoint",
                       "activeRoundId", "pendingRequest", "allowImportDirectory"} or (
            set(schemas["McpStatusResponse"]["properties"]) != {"grants", "protocolVersion", "port"}):
        raise ValueError("Unreviewed MCP grant status fields")
    for name in ("McpGrantDto", "McpStatusResponse", "McpCreateGrantResponse"):
        schemas[name]["additionalProperties"] = False
    for name in ("McpGrantDto", "McpCreateGrantRequest"):
        schemas[name]["properties"]["projectSessionId"].update(minLength=1, pattern=r"\S")
        schemas[name]["allOf"] = [{
            "if": {"required": [flag], "properties": {flag: {"const": True}}},
            "then": {"properties": {"allowEdit": {"const": True}}},
        } for flag in ("allowLibrary", "allowSave")]
        schemas[name]["allOf"].append({
            "if": {"required": ["allowNetwork"], "properties": {"allowNetwork": {"const": True}}},
            "then": {"required": ["allowLibrary"], "properties": {"allowLibrary": {"const": True}}},
        })
    grant["allOf"].append({
        "if": {"required": ["allowImportDirectory"], "properties": {"allowImportDirectory": {"const": True}}},
        "then": {"properties": {"allowEdit": {"const": True}}},
    })
    request = schemas["McpCreateGrantRequest"]
    request["properties"]["importDirectoryHandleId"].update(pattern=r"^mcp-dir-[0-9a-f]{32}$")
    request["allOf"].append({
        "if": _has("importDirectoryHandleId"),
        "then": {"properties": {"allowEdit": {"const": True}}},
    })
    request["properties"]["saveTargetHandleId"].update(pattern=r"\S", minLength=1)
    request["allOf"].append({
        "if": _has("saveTargetHandleId"),
        "then": {"required": ["allowSave"], "properties": {"allowSave": {"const": True}}},
    })
    fields["activeRoundId"].update(minLength=1)
    pending = schemas["McpUserRequestDto"]
    pending["additionalProperties"] = False
    pending["properties"]["action"]["enum"] = ["new", "open", "recent", "recover", "close", "shareDraft"]
    pending["properties"]["requestId"].update(minLength=1, pattern=r"\S")
    grant["allOf"].extend([
        {"if": _has("pendingRequest"),
         "then": {"properties": {"attached": {"const": True}, "allowEdit": {"const": True}}}},
        {"if": {"required": ["pendingRequest"], "properties": {"pendingRequest": {
            "properties": {"action": {"const": "shareDraft"}}}}},
         "then": {"properties": {"allowLibrary": {"const": True}}}},
    ])
    response = schemas["McpUserResponseRequest"]
    for key in ("pendingRequestId", "draftId", "expectedDraftRevision"):
        response["properties"][key].update(minLength=1, pattern=r"\S")
    response["allOf"] = [{"if": {"anyOf": [_has("draftId"), _has("expectedDraftRevision")]},
                          "then": {"allOf": [_has("draftId", "expectedDraftRevision"),
                                             {"properties": {"accept": {"const": True}}}]}}]
    schemas["McpStatusResponse"]["properties"]["port"].update(minimum=1024, maximum=65535)
    schemas["McpCreateGrantRequest"]["properties"]["port"].update(
        minimum=1024, maximum=65535, description="本机独立端口。省略时使用已保存值，初始值 27643。")
    fields["grantId"].update(minLength=1)
    fields["checkpointCount"].update(minimum=0)
    fields["paused"]["description"] = "仅暂停写入，不断开已绑定的 Agent。"
    fields["endpoint"].update(format="uri", minLength=1)
    fields["expiresAtUtc"]["description"] = "本机免令牌模式使用 DateTimeOffset.MaxValue，实际有效期受工程会话和 GUI 租约约束。"
    local = {"properties": {"local": {"const": True}}}
    grant.update({"if": local, "then": {"required": ["endpoint"]}, "else": {"not": {"required": ["endpoint"]}}})
    receipt = schemas["McpCreateGrantResponse"]
    receipt["properties"]["token"]["description"] = "本机免令牌模式为空字符串。其他授权的私密 Bearer 禁止放入 URL、日志或工程。"
    receipt["properties"]["endpoint"].update(format="uri", minLength=1)
    receipt.update({"if": {"properties": {"grant": local}},
                    "then": {"properties": {"token": {"const": ""}}},
                    "else": {"properties": {"token": {"minLength": 1}}}})


def _review_note(note, region):
    for name in ("x", "y"):
        region["properties"][name].update(minimum=0, maximum=1)
    for name in ("width", "height"):
        region["properties"][name].update(exclusiveMinimum=0, maximum=1)
    region["description"] = "成片归一化矩形。服务另校验 x + width 与 y + height 均不超过 1。"
    fields = note["properties"]
    fields["annotationId"].update(minLength=1, maxLength=96, pattern=r"\S")
    fields["text"].update(minLength=1, maxLength=2000, pattern=r"\S")
    fields["intent"]["enum"] = ["change", "approve"]
    fields["scope"]["enum"] = ["project", "line", "region", "application"]
    for name in ("branchId", "lineId", "applicationId", "recipeId", "tokenId", "nodeId", "clipId", "frameIndex", "endFrameIndex"):
        field = fields[name]
        if "anyOf" in field:
            field = field["anyOf"][0]
        if name == "frameIndex":
            field.update(minimum=0, description="起始帧，从 0 开始，必须小于本轮 frameCount。")
        elif name == "endFrameIndex":
            field.update(minimum=1, description="区间最后一帧，含该帧。服务校验 frameIndex < endFrameIndex < frameCount。")
        else:
            field.update(minLength=1, maxLength=256, pattern=r"\S")
    note["allOf"] = [
        {"if": {"properties": {"scope": {"const": "line"}}}, "then": _has("branchId", "lineId")},
        {"if": {"properties": {"scope": {"const": "region"}}}, "then": _has("region")},
        {"if": {"properties": {"scope": {"const": "application"}}}, "then": _has("applicationId")},
        {"if": _has("region"), "then": _has("frameIndex")},
        {"if": _has("endFrameIndex"), "then": _has("frameIndex")},
        {"if": _has("lineId"), "then": _has("branchId")},
        {"if": _has("branchId"), "then": _has("lineId")},
        {"if": _has("tokenId"), "then": _has("branchId", "lineId")},
        {"if": _has("recipeId"), "then": _has("applicationId")},
    ]


def configure_collaboration(schemas):
    _grants(schemas)
    for suffix in ("", "Input"):
        _review_note(schemas["ReviewNoteDto" + suffix], schemas["ReviewRegionDto" + suffix])
    film = schemas["ReviewFilmDto"]["properties"]
    film["mimeType"]["enum"] = FILM_MIMES
    for name in ("width", "height", "fpsNumerator", "fpsDenominator", "frameCount"):
        film[name]["minimum"] = 1
        schemas["ReviewPreviewDto"]["properties"][name]["minimum"] = 1
    schemas["ReviewPreviewDto"]["properties"]["sourceSha256"].update(pattern="^[a-fA-F0-9]{64}$")
    schemas["ReviewRoundDto"]["not"] = {"required": ["film", "preview"]}
    review = schemas["ReviewRoundDto"]["properties"]
    review["state"]["enum"] = ["rendering", "failed", "pending", "submitted", "approved"]
    review["notes"]["maxItems"] = 100
    review["feedback"]["maxLength"] = 4000

    request = schemas["ReviewChangeRequest"]
    fields = request["properties"]
    fields["action"]["enum"] = ["start", "draft", "submit", "approve", "align", "reopen"]
    fields["roundId"].update(minLength=1, pattern=r"\S")
    fields["notes"]["anyOf"][0]["maxItems"] = 100
    fields["feedback"]["anyOf"][0]["maxLength"] = 4000
    no_draft = {"notes": {"type": "null"}, "feedback": {"type": "null"}}
    request["oneOf"] = [
        {"required": ["expectedRevision"], "properties": {"action": {"const": "start"},
          "roundId": {"format": "uuid"}, "expectedRevision": {"type": "string"},
          "expectedReviewRevision": {"const": "0"}, **no_draft}},
        {"required": ["notes"], "properties": {"action": {"const": "draft"}, "notes": {"type": "array"},
                                               "expectedRevision": {"type": "null"}}},
        {"properties": {"action": {"enum": ["submit", "approve"]}, "expectedRevision": {"type": "null"}, **no_draft}},
        {"required": ["expectedRevision"], "properties": {"action": {"enum": ["align", "reopen"]},
                                                           "expectedRevision": {"type": "string"}, **no_draft}},
    ]
