namespace MakoKaraGenerator.Scripting.V2;

public readonly partial struct TextFrame
{
    /// <summary>当前帧的固定订阅事件查询，需声明 timeline.events.v2。</summary>
    public FrameEvents Events => Source.EventsAt(TimeUs);
}
