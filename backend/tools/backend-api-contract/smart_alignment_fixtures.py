"""Karaoke double alignment command shapes and read-only preview results."""

PREFIX = "smart-alignment-"


def fixtures():
    preview = dict(type="orchestration.previewBasicLayout", branchId="primary", preset="KaraokeDouble",
                   layoutName="卡拉 OK 双行", slotNames=["上", "下"], selectedSegmentName="选中", retainedSegmentName="保留")
    apply = dict(preview, type="orchestration.applyBasicLayout", selectedLineIds=["line-1", "line-2"])
    result = dict(branchId="primary", preset="KaraokeDouble", scope="source", affectedLines=2,
                  existingClips=0, preservedNodes=4, splitClips=0, changed=False, wouldChange=True)
    return [
        dict(name=PREFIX + name, schema=schema, value=value, valid=valid)
        for name, schema, value, valid in (
            ("preserve", "ProjectCommandDtoInput", preview, True),
            ("measure", "ProjectCommandDtoInput", dict(preview, smartAlignment=True), True),
            ("reset", "ProjectCommandDtoInput", dict(apply, smartAlignment=False), True),
            ("null", "ProjectCommandDtoInput", dict(preview, smartAlignment=None), False),
            ("other-preset", "ProjectCommandDtoInput", dict(apply, preset="DoubleCentered", smartAlignment=True), False),
            ("preview", "BasicLayoutCommandResultDto", result, True),
        )
    ]
