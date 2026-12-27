using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Particles.V2;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed partial class FrameEffectHost
{
    // 单个曝光绑定调用链，不在会话上留下跨帧状态。不同并发请求仍走各自的准备预算。
    private readonly AsyncLocal<Exposure?> _exposure = new();

    internal IDisposable BeginExposure()
    {
        if (_exposure.Value is not null) throw new InvalidOperationException("不能嵌套快门曝光。");
        return _exposure.Value = new Exposure(this);
    }

    private sealed class Exposure(FrameEffectHost owner) : IDisposable
    {
        private (RenderTarget Target, OutputMode Mode, CancellationToken Token)? _identity;
        private V2AnchorQueryBudget? _budget;
        private bool _closed;
        internal Dictionary<long, PreparedRenderFrame> Frames { get; } = [];
        internal ParticleQueryBudget Particles { get; } = owner.V2Budgets.CreateParticleQuery();

        internal V2AnchorQueryBudget Budget(PreparedRenderFrame text, CancellationToken token)
        {
            ObjectDisposedException.ThrowIf(_closed, this);
            var key = (text.Target, text.OutputMode, token);
            _identity ??= key;
            if (_identity.Value != key)
                throw new PreparedFrameException("ShutterInputMismatch", "同一曝光的渲染目标、输出模式和取消范围必须一致。");
            return _budget ??= owner.V2Budgets.CreateAnchorQuery(token);
        }

        public void Dispose()
        {
            if (_closed) return;
            _closed = true;
            Frames.Clear();
            owner._exposure.Value = null;
        }
    }
}
