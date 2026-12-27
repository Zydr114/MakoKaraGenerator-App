using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

internal static class MotionBlurMapping
{
    internal static MotionBlurSettingsDto ToDto(this MotionBlurSettings value) =>
        new(value.Enabled, value.ShutterAngle, value.SampleCount, value.SamplePattern.ToString());

    internal static MotionBlurSettings? ToSettings(this MotionBlurSettingsDto value)
    {
        if (value.SamplePattern != nameof(MotionBlurSamplePattern.Uniform)) return null;
        var settings = new MotionBlurSettings
        {
            Enabled = value.Enabled,
            ShutterAngle = value.ShutterAngle,
            SampleCount = value.SampleCount,
        };
        return settings.IsValid ? settings : null;
    }
}
