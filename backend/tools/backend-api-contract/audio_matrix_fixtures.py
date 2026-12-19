"""Wire examples for audio matrix planning, model management and export."""

from export_fallback_fixtures import REPORT, RESULT

PREFIX = "audio-matrix-"


def fixtures():
    tracks = [{"recipe": "original", "semitones": 0}, {"recipe": "guide", "semitones": 2}]
    matrix = {"outputMode": "separateFiles", "tracks": tracks, "backingGainDb": -3, "guideGainDb": -18}
    plan = {"tracks": tracks, "separationStages": ["stage1", "stage2"],
            "stemShifts": [{"stem": stem, "semitones": 2} for stem in ["inst", "backing", "lead"]],
            "videoRenderCount": 1, "audioEncodeCount": 2, "outputFileCount": 2}
    report = {"outputMode": "separateFiles", "plan": plan,
              "tracks": [{**track, "title": title, "mixGain": 1} for track, title in zip(tracks, ["原唱 原调", "弱导唱 +2"])],
              "files": [{"fileName": name, "sizeBytes": 400, "sha256": "b" * 64}
                        for name in ["01-original-0.mp4", "02-guide-+2.mp4"]]}
    selected_default = {**matrix, "outputMode": "multitrack", "defaultTrack": tracks[1]}
    model = {"id": "local-mdx", "name": "Local MDX", "sha256": "a" * 64, "nfft": 5120, "dimF": 2048,
             "dimT": 256, "compensation": 1.065, "primaryStem": "Instrumental", "stage": "stage2"}
    metadata = {"requestId": "matrix-export-1", "hostInstanceId": "host-H", "validUntilUtc": "2026-12-10T12:00:00Z"}
    return [
        {"name": PREFIX + name, "schema": schema, "value": value, "valid": valid}
        for name, schema, value, valid in (
            ("plan-request", "AudioMatrixDtoInput", matrix, True),
            ("default-track-request", "AudioMatrixDtoInput", selected_default, True),
            ("empty-tracks", "AudioMatrixDtoInput", {**matrix, "tracks": []}, False),
            ("pitch-out-of-range", "AudioMatrixDtoInput", {**matrix, "tracks": [{"recipe": "guide", "semitones": 13}]}, False),
            ("guide-gain-out-of-range", "AudioMatrixDtoInput", {**matrix, "guideGainDb": 1}, False),
            ("plan-response", "AudioExportPlanDto", plan, True),
            ("direct-pitch-plan", "AudioExportPlanDto", {
                "tracks": [{"recipe": "original", "semitones": -3}], "separationStages": [],
                "stemShifts": [{"stem": "mix", "semitones": -3}],
                "videoRenderCount": 1, "audioEncodeCount": 1, "outputFileCount": 1}, True),
            ("model-register", "MdxModelDtoInput", model, True),
            ("model-invalid-hash", "MdxModelDtoInput", {**model, "sha256": "a" * 32}, False),
            ("model-external-download", "MdxModelDtoInput", {**model, "downloadUrl": "https://example.com/model.onnx"}, False),
            ("model-catalog", "AudioModelsResponse", {"models": [{"model": model, "available": True, "sizeBytes": 52786726}]}, True),
            ("export-request", "ExportJobRequest", {"expectedRevision": "1", "includeAudio": True, "audioMatrix": matrix,
                 "metadata": metadata}, True),
            ("export-report", "ExportResultReport", {**REPORT, "audioIncluded": True, "audioDurationUs": "100000",
                 "audioCodec": "aac", "actualAudioDurationUs": "100000", "audioMatrix": report}, True),
            ("export-archive", "ExportJobResultDto", {**RESULT, "artifact": {**RESULT["artifact"], "contentType": "application/zip"}}, True),
            ("export-file-set", "ExportJobResultDto", {**RESULT, "artifact": {**RESULT["artifact"],
                 "contentType": "application/vnd.makokara.video-set+json"}}, True),
            ("export-file-set-report", "ExportResultReport", {**REPORT, "audioIncluded": True, "audioDurationUs": "100000",
                 "audioCodec": "aac", "actualAudioDurationUs": "100000", "audioMatrix": {**report, "fileSet": "files-v1"}}, True),
            ("phase-progress", "BackendJobProgressDto", {"stage": "separating-vocals", "completedFrames": 0,
                 "totalFrames": 90, "phaseCompletedUnits": 400, "phaseTotalUnits": 1000}, True),
            ("phase-progress-device", "BackendJobProgressDto", {"stage": "separating-vocals", "completedFrames": 0,
                 "totalFrames": 90, "phaseCompletedUnits": 400, "phaseTotalUnits": 1000, "phaseDevice": "CPU",
                 "phaseStep": 1, "phaseTotalSteps": 2, "phaseEtaSeconds": 12.5}, True),
        )
    ]
