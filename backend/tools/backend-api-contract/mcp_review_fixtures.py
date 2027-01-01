"""Synthetic project-scoped review examples without media bytes or local paths."""

PREFIX = "mcp-review-"


def fixtures():
    metadata = dict(requestId="request-example", hostInstanceId="host-example", validUntilUtc="2027-01-01T00:01:00Z")
    region = dict(x=0.1, y=0.5, width=0.8, height=0.25)
    note = dict(annotationId="n1", scope="region", intent="change", frameIndex=12, region=region, text="请上移字幕。")
    line = dict(annotationId="n2", scope="line", intent="approve", branchId="primary", lineId="l1", text="保留这一行。")
    app = dict(annotationId="n3", scope="application", intent="change", applicationId="a1", recipeId="r1", text="减弱辉光。")
    base = dict(roundId="round-one", expectedReviewRevision="1", metadata=metadata)
    draft = dict(base, action="draft", notes=[note, line, app], feedback="留出底部空间。")
    film = dict(artifactId="film-one", mimeType="video/webm", width=1280, height=720, fpsNumerator=30,
                fpsDenominator=1, frameCount=90, durationUs="3000000", sizeBytes="24000", sha256="a" * 64, hasAudio=True)
    review = dict(roundId="round-one", projectRevision="7", reviewRevision="1", state="submitted",
                  summary="调整主歌版式", createdAtUtc="2027-01-01T00:00:00Z", notes=[note, line, app],
                  replies=[dict(annotationId="n1", text="已上移。", evidence="检查第 12 帧。")], film=film)
    snapshot = {k: v for k, v in film.items() if k not in {"sizeBytes", "sha256", "mimeType"}}
    snapshot.update(artifactId="preview-one", sourceSha256="b" * 64)
    current = {k: v for k, v in review.items() if k != "film"}
    current.update(preview=snapshot, notes=[dict(note, endFrameIndex=35), line, app])
    start = dict(base, action="start", roundId="c01a4bc3-40d6-4211-a0d9-740b0fb34c88",
                 expectedReviewRevision="0", expectedRevision="7")
    status = dict(projectSessionId="project-example", projectRevision="8", rounds=[review], protocolVersion="1")
    return [
        dict(name=PREFIX + name, schema=schema, value=value, valid=valid)
        for name, schema, value, valid in (
            ("start", "ReviewChangeRequest", start, True),
            ("bad-start", "ReviewChangeRequest", dict(start, expectedReviewRevision="1"), False),
            ("snapshot", "ReviewRoundDto", current, True),
            ("both-media", "ReviewRoundDto", dict(current, film=film), False),
            ("token", "ReviewNoteDtoInput", dict(line, tokenId="t1"), True),
            ("orphan-token", "ReviewNoteDtoInput", dict(note, tokenId="t1"), False),
            ("rounds", "CollaborationResponse", status, True),
            ("bad-state", "ReviewRoundDto", dict(review, state="unfinished"), False),
            ("bad-mime", "ReviewFilmDto", dict(film, mimeType="image/png"), False),
            ("numeric-size", "ReviewFilmDto", dict(film, sizeBytes=24000), False),
            ("draft", "ReviewChangeRequest", draft, True),
            ("clear", "ReviewChangeRequest", dict(base, action="draft", notes=[]), True),
            ("submit", "ReviewChangeRequest", dict(base, action="submit"), True),
            ("approve", "ReviewChangeRequest", dict(base, action="approve"), True),
            ("align", "ReviewChangeRequest", dict(base, action="align", expectedRevision="8"), True),
            ("reopen", "ReviewChangeRequest", dict(base, action="reopen", expectedRevision="9"), True),
            ("draft-needs-notes", "ReviewChangeRequest", dict(base, action="draft"), False),
            ("approve-draft", "ReviewChangeRequest", dict(draft, action="approve"), False),
            ("align-needs-revision", "ReviewChangeRequest", dict(base, action="align"), False),
            ("unknown-action", "ReviewChangeRequest", dict(base, action="release"), False),
            ("unknown-field", "ReviewChangeRequest", dict(draft, grantId="other"), False),
            ("unknown-note-field", "ReviewNoteDtoInput", dict(note, status="accepted"), False),
            ("unknown-region-field", "ReviewRegionDtoInput", dict(region, scale=2), False),
            ("point-without-region", "ReviewNoteDtoInput", dict(line, frameIndex=0), True),
            ("missing-frame", "ReviewNoteDtoInput", dict(note, frameIndex=None), False),
            ("missing-region", "ReviewNoteDtoInput", dict(note, region=None), False),
            ("frame-range", "ReviewNoteDtoInput", dict(note, endFrameIndex=35), True),
            ("nullable-end", "ReviewNoteDtoInput", dict(note, endFrameIndex=None), True),
            ("range-no-start", "ReviewNoteDtoInput", dict(line, endFrameIndex=1), False),
            ("range-null-start", "ReviewNoteDtoInput", dict(line, frameIndex=None, endFrameIndex=1), False),
            ("range-zero-end", "ReviewNoteDtoInput", dict(line, frameIndex=0, endFrameIndex=0), False),
            ("negative-frame", "ReviewNoteDtoInput", dict(note, frameIndex=-1), False),
            ("invalid-recipe", "ReviewNoteDtoInput", dict(app, scope="project", applicationId=None), False),
            ("unpaired-line", "ReviewNoteDtoInput", dict(line, scope="project", branchId=None), False),
            ("zero-width", "ReviewRegionDtoInput", dict(region, width=0), False),
            ("range", "ReviewRegionDtoInput", dict(region, y=1.5), False),
        )
    ]
