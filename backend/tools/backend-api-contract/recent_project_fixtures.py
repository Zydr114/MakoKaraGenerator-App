"""Wire examples for recent projects and project storage summaries."""

PREFIX = "recent-project-"


def fixtures(product_version):
    versions = {"requiredProjectSchemaVersion": 42, "requiredLyricsSchemaVersion": 22}
    display_path = "/projects/song.mkgproj"
    opened_at = "2026-12-06T04:00:00Z"
    peek = {**versions, "exists": True, "storageKind": "archive", "name": "示例歌曲",
            "projectSchemaVersion": 42, "lyricsSchemaVersion": 22, "applicationVersion": product_version,
            "savedAtUtc": opened_at, "compatibility": "compatible", "message": "工程格式兼容。"}
    entry = {"entryId": "0123456789abcdef", "name": "示例歌曲", "displayPath": display_path,
             "lastOpenedAtUtc": opened_at, "peek": peek}
    response = {**versions, "currentApplicationVersion": product_version, "entries": [entry], "protocolVersion": "1"}
    metadata = {"requestId": "recent-open-1", "hostInstanceId": "host-H", "validUntilUtc": "2026-12-06T04:01:00Z"}
    grant = {"handleId": "handle-H", "canWrite": False, "displayPath": display_path, "peek": peek, "protocolVersion": "1"}
    summary = {"projectSessionId": "project-P", "hostInstanceId": "host-H", "projectRevision": "1",
               "name": "示例歌曲", "audioAssetId": "", "lyricsLineCount": 0, "isDirty": False, "canUndo": False,
               "canRedo": False, "protocolVersion": "1", "hasPath": True, "isReadOnly": True,
               "schemaVersion": 42, "storageKind": "archive", "displayPath": display_path}
    return [
        {"name": PREFIX + name, "schema": schema, "value": value, "valid": valid}
        for name, schema, value, valid in (
            ("list", "RecentProjectsResponse", response, True),
            ("empty-list", "RecentProjectsResponse", {**response, "entries": []}, True),
            ("missing-peek", "ProjectContainerPeekDto", {**versions, "exists": False, "storageKind": "unknown",
                "compatibility": "invalidFormat", "message": "工程路径不存在。"}, True),
            ("open-grant-default", "RecentProjectOpenGrantRequest", {}, True),
            ("open-grant-read", "RecentProjectOpenGrantRequest", {"access": "read", "metadata": metadata}, True),
            ("open-grant-invalid-access", "RecentProjectOpenGrantRequest", {"access": "write"}, False),
            ("open-grant-extra-path", "RecentProjectOpenGrantRequest", {"path": display_path}, False),
            ("open-grant-response", "ProjectPathGrantResponse", grant, True),
            ("summary", "ProjectSessionSummaryResponse", summary, True),
            ("summary-unknown-storage", "ProjectSessionSummaryResponse", {**summary, "storageKind": "unknown"}, False),
        )
    ]
