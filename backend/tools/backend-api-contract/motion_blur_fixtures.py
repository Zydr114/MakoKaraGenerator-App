"""Project shutter settings and one-shot export overrides."""

PREFIX = "motion-blur-"
DEFAULT = dict(enabled=False, shutterAngle=180, sampleCount=8, samplePattern="Uniform")


def fixtures():
    motion = dict(DEFAULT, enabled=True, shutterAngle=135.5, sampleCount=12)
    command = dict(type="composition.setMotionBlur", motionBlur=motion)
    export = dict(expectedRevision="3", includeAudio=False, format="transparentProRes4444",
                  metadata=dict(requestId="shutter-export", hostInstanceId="host-H", validUntilUtc="2026-12-27T12:00:00Z"))
    return [
        dict(name=PREFIX + name, schema=schema, value=value, valid=valid)
        for name, schema, value, valid in (
            ("create", "CompositionDtoInput", dict(motionBlur=DEFAULT), True),
            ("edit", "SetMotionBlurCommandDtoInput", command, True),
            ("missing-values", "SetMotionBlurCommandDtoInput", dict(command, motionBlur=dict(enabled=False)), False),
            ("out-of-range", "MotionBlurSettingsDtoInput", dict(motion, shutterAngle=360.1), False),
            ("pattern", "MotionBlurSettingsDtoInput", dict(motion, samplePattern="Random"), False),
            ("extra", "MotionBlurSettingsDtoInput", dict(motion, seed=1), False),
            ("export-inherit", "ExportJobRequest", export, True),
            ("export-override", "ExportJobRequest", dict(export, motionBlur=motion), True),
            ("export-over-budget", "ExportJobRequest", dict(export, motionBlur=dict(motion, sampleCount=17)), False),
        )
    ]
