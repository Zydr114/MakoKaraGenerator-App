"""Synthetic GUI grant wire examples. Never record a live MCP bearer."""

PREFIX = "mcp-grant-"


def fixtures():
    metadata = dict(requestId="request-example", hostInstanceId="host-example", validUntilUtc="2027-01-01T00:01:00Z")
    create = dict(projectSessionId="project-example", allowEdit=False, metadata=metadata)
    grant = dict(grantId="grant-example", projectSessionId=create["projectSessionId"], allowEdit=False,
                 attached=False, expiresAtUtc="2027-01-01T04:00:00Z", checkpointCount=0, paused=False,
                 local=False, allowLibrary=False, allowSave=False, allowNetwork=False, allowImportDirectory=False)
    receipt = dict(grant=grant, token="synthetic-example", endpoint="http://127.0.0.1:12345/mcp", protocolVersion="1")
    local = dict(grant, local=True, endpoint=receipt["endpoint"], expiresAtUtc="9999-12-31T23:59:59.9999999+00:00")
    status = dict(port=12345, grants=[dict(grant, attached=True)], protocolVersion="1")
    pause = dict(paused=True, metadata=metadata)
    pending = dict(requestId="p1", action="open", projectRevision="7")
    answer = dict(pendingRequestId="p1", accept=False, metadata=metadata)
    share = dict(answer, accept=True, draftId="draft-" + "a" * 32, expectedDraftRevision="sha256:" + "b" * 64)
    edited = dict(grant, allowEdit=True, attached=True, checkpointCount=1, paused=True, activeRoundId="r1", lastEditRevision="7")
    return [
        dict(name=PREFIX + name, schema=schema, value=value, valid=valid)
        for name, schema, value, valid in (
            ("custom-port", "McpCreateGrantRequest", dict(create, port=27643), True),
            ("bad-port", "McpCreateGrantRequest", dict(create, port=1023), False),
            ("large-port", "McpCreateGrantRequest", dict(create, port=65536), False),
            ("read-only", "McpCreateGrantRequest", create, True),
            ("edit", "McpCreateGrantRequest", dict(create, allowEdit=True), True),
            ("import-folder", "McpCreateGrantRequest", dict(create, allowEdit=True, importDirectoryHandleId="mcp-dir-" + "a"*32), True),
            ("import-needs-edit", "McpCreateGrantRequest", dict(create, importDirectoryHandleId="mcp-dir-" + "a"*32), False),
            ("import-no-path", "McpCreateGrantRequest", dict(create, allowEdit=True, importDirectoryHandleId="/tmp"), False),
            ("import-not-project-handle", "McpCreateGrantRequest", dict(create, allowEdit=True, importDirectoryHandleId="handle-" + "a"*32), False),
            ("import-active", "McpGrantDto", dict(edited, allowImportDirectory=True), True),
            ("import-read-only", "McpGrantDto", dict(grant, allowImportDirectory=True), False),
            ("save-current", "McpCreateGrantRequest", dict(create, allowEdit=True, allowSave=True), True),
            ("save-selected", "McpCreateGrantRequest", dict(create, allowEdit=True, allowSave=True, saveTargetHandleId="h"), True),
            ("save-needs-edit", "McpCreateGrantRequest", dict(create, allowSave=True), False),
            ("handle-needs-save", "McpCreateGrantRequest", dict(create, allowEdit=True, saveTargetHandleId="h"), False),
            ("hidden-handle", "McpGrantDto", dict(edited, allowSave=True, saveTargetHandleId="h"), False),
            ("network", "McpCreateGrantRequest", dict(create, allowEdit=True, allowLibrary=True, allowNetwork=True), True),
            ("network-needs-library", "McpCreateGrantRequest", dict(create, allowEdit=True, allowNetwork=True), False),
            ("local-library", "McpCreateGrantRequest", dict(create, local=True, allowEdit=True, allowLibrary=True), True),
            ("library-needs-edit", "McpCreateGrantRequest", dict(create, allowLibrary=True), False),
            ("local-receipt", "McpCreateGrantResponse", dict(receipt, grant=local, token=""), True),
            ("local-with-token", "McpCreateGrantResponse", dict(receipt, grant=local), False),
            ("local-status", "McpStatusResponse", dict(status, grants=[local]), True),
            ("local-no-endpoint", "McpGrantDto", dict(grant, local=True), False),
            ("missing-scope", "McpCreateGrantRequest", dict(projectSessionId="project-example", metadata=metadata), False),
            ("blank-session", "McpCreateGrantRequest", dict(create, projectSessionId=" "), False),
            ("injected-owner", "McpCreateGrantRequest", dict(create, ownerClientId="another"), False),
            ("missing-receipt", "McpCreateGrantRequest", dict(projectSessionId="project-example", allowEdit=False), False),
            ("receipt", "McpCreateGrantResponse", receipt, True),
            ("empty-token", "McpCreateGrantResponse", dict(receipt, token=""), False),
            ("attached", "McpStatusResponse", status, True),
            ("pause", "McpPauseRequest", pause, True),
            ("resume", "McpPauseRequest", dict(pause, paused=False), True),
            ("missing-paused", "McpPauseRequest", dict(metadata=metadata), False),
            ("missing-pause-metadata", "McpPauseRequest", dict(paused=True), False),
            ("pause-injected-scope", "McpPauseRequest", dict(pause, allowEdit=True), False),
            ("paused-with-edit", "McpStatusResponse", dict(status, grants=[edited]), True),
            ("negative-revision", "McpGrantDto", dict(edited, lastEditRevision="-1"), False),
            ("pending-request", "McpGrantDto", dict(edited, pendingRequest=pending), True),
            ("request-without-attach", "McpGrantDto", dict(edited, attached=False, pendingRequest=pending), False),
            ("request-unknown", "McpGrantDto", dict(edited, pendingRequest=dict(pending, action="delete")), False),
            ("request-path", "McpGrantDto", dict(edited, pendingRequest=dict(pending, path="unexpected")), False),
            ("request-library", "McpGrantDto", dict(edited, pendingRequest=dict(pending, action="shareDraft")), False),
            ("request-share", "McpGrantDto", dict(edited, allowLibrary=True, pendingRequest=dict(pending, action="shareDraft")), True),
            ("decline", "McpUserResponseRequest", answer, True),
            ("accept", "McpUserResponseRequest", dict(answer, accept=True), True),
            ("share", "McpUserResponseRequest", share, True),
            ("unpaired", "McpUserResponseRequest", dict(answer, accept=True, draftId=share["draftId"]), False),
            ("decline-share", "McpUserResponseRequest", dict(share, accept=False), False),
            ("missing-accept", "McpUserResponseRequest", dict(pendingRequestId="p1", metadata=metadata), False),
            ("extra-action", "McpUserResponseRequest", dict(answer, action="close"), False),
            ("numeric-revision", "McpGrantDto", dict(edited, lastEditRevision=7), False),
            ("null-revision", "McpGrantDto", dict(edited, lastEditRevision=None), False),
            ("revoked", "McpStatusResponse", dict(status, grants=[]), True),
            ("leaked-token", "McpStatusResponse", dict(status, token=receipt["token"]), False),
            ("nested-token", "McpStatusResponse", dict(status, grants=[dict(grant, token=receipt["token"])]), False),
            ("negative-checkpoints", "McpStatusResponse", dict(status, grants=[dict(grant, checkpointCount=-1)]), False),
        )
    ]
