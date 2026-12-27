namespace MakoKaraGenerator.Core.Projects;

/// <summary>曝光窗口内的子样本分布。</summary>
public enum MotionBlurSamplePattern
{
    /// <summary>将窗口均分并取每段的中心时刻。</summary>
    Uniform,
}

/// <summary>工程级快门。预览和导出默认使用同一组参数，关闭时只渲染当前时刻。</summary>
public sealed record MotionBlurSettings
{
    /// <summary>是否启用运动模糊。</summary>
    public bool Enabled { get; init; }

    /// <summary>快门角度。360 度对应完整一帧时长。</summary>
    public double ShutterAngle { get; init; } = 180;

    /// <summary>每帧的子样本数，范围为 1 到 16。</summary>
    public int SampleCount { get; init; } = 8;

    /// <summary>曝光窗口内的采样分布。</summary>
    public MotionBlurSamplePattern SamplePattern { get; init; } = MotionBlurSamplePattern.Uniform;

    /// <summary>关闭时同样校验持久化参数，防止下次启用隐含非法设置。</summary>
    public bool IsValid => ShutterAngle is >= 0 and <= 360 && SampleCount is >= 1 and <= 16
        && SamplePattern == MotionBlurSamplePattern.Uniform;
}
