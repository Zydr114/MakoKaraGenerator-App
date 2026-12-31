using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting;

// 同一套规则在 SDK 单次求值、宿主跨实例合成时各执行一次。原始载荷不因后写覆盖而退费。
internal sealed class GraphBindingBudget(GraphBindingBudget.Scope scope)
{
    internal enum Scope { Evaluation, Frame }

    internal const int MaximumMaterialWritesPerTarget = 256;
    internal const int MaximumGraphWrites = 256;
    internal const int MaximumTransientStyles = 256;
    internal const int MaximumMaterialLayers = 256;
    internal const int MaximumWritesPerLayer = 256;
    internal const int MaximumDeclaredGlows = 256;
    internal const int MaximumScalars = 65_536;
    internal const long MaximumBytes = 8 * 1024 * 1024;

    private Dictionary<TextTarget, int>? _materialWrites;
    private Dictionary<(EffectInstanceId Owner, int Layer), int>? _layerWrites;
    private int _graphWrites, _transientStyles, _scalars;
    private long _bytes;

    internal void ChargeGraph(TextWrite.GraphBinding write, CancellationToken token)
    {
        CheckCount(write, "图绑定写入次数", _graphWrites, 1, MaximumGraphWrites, token);
        var binding = write.Value;
        ChargePayload(write, binding.Graph.Identity, binding.Parameters, binding.Uniforms, binding.Transforms, 0, 0, token);
        _graphWrites++;
    }

    // 已唱与未唱在 writer 中展开。字族、基础字、标记及不同装载各自计数，跨实例共享同一目标。
    internal void ChargeMaterial(TextWrite write, CancellationToken token)
    {
        _materialWrites ??= [];
        int used = _materialWrites.GetValueOrDefault(write.Target);
        int count = write is TextWrite.Strokes strokes ? Math.Max(1, strokes.Layers.Length) : 1;
        CheckCount(write, "单目标材质写入次数", used, count, MaximumMaterialWritesPerTarget, token);
        switch (write)
        {
            case TextWrite.Fill fill:
                ChargeMaterialValue(write, fill.Material, token);
                break;
            case TextWrite.Strokes stroke:
                if (stroke.Layers.IsEmpty) ChargeMaterialValue(write, null, token);
                foreach (var layer in stroke.Layers) ChargeMaterialValue(write, layer.Material, token);
                break;
            case TextWrite.MaterialUniform uniform:
                ArgumentException.ThrowIfNullOrWhiteSpace(uniform.NodeId);
                ArgumentException.ThrowIfNullOrWhiteSpace(uniform.Name);
                ArgumentNullException.ThrowIfNull(uniform.Value);
                ChargePayload(write, uniform.Material.Identity, ParameterValues.Empty,
                    GraphUniformValues.Empty, GraphTransformValues.Empty, 0, 0, token);
                break;
            default: throw Invalid("未知材质事务写入。");
        }
        _materialWrites[write.Target] = used + count;
    }

    internal void ChargeLayer(EffectInstanceId owner, TextWrite.MaterialLayer write, CancellationToken token)
    {
        // 更新句柄不会追加一层，但每个完整快照仍需验证并限制反复改写。
        _layerWrites ??= [];
        var key = (owner, write.Id);
        if (!_layerWrites.TryGetValue(key, out int used))
            CheckCount(write, "临时材质层数", _layerWrites.Count, 1, MaximumMaterialLayers, token);
        CheckCount(write, "单层材质写入次数", used, 1, MaximumWritesPerLayer, token);
        ChargeMaterialValue(write, write.Material, token);
        _layerWrites[key] = used + 1;
    }

    internal void ChargeTransientStyle(TextWrite.TransientGlow write, CancellationToken token)
    {
        ValidateExtent(write.Value.SpreadPx + 3d * write.Value.BlurRadiusPx);
        ChargeDecoration(write, 8, 64 + 2L * (write.SlotId?.Length ?? 0), token);
    }

    internal void ChargeTransientStyle(TextWrite.TransientShadow write, CancellationToken token)
    {
        var shadow = write.Value;
        ValidateExtent(shadow.DistancePx + shadow.SpreadPx + 3d * shadow.BlurRadiusPx);
        int count = shadow.Gradient?.Stops.Length ?? 0;
        ChargeDecoration(write, 10 + 5L * count, 80L + 40L * count, token);
    }

    private void ChargeDecoration(TextWrite write, long scalars, long bytes, CancellationToken token)
    {
        CheckCount(write, "临时辉光与阴影总数", _transientStyles, 1, MaximumTransientStyles, token);
        ChargePayload(write, null, ParameterValues.Empty, GraphUniformValues.Empty, GraphTransformValues.Empty, scalars, bytes, token);
        _transientStyles++;
    }

    private void CheckCount(TextWrite write, string dimension, int used, int count, int limit, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (count > limit - used) throw Exceeded(write, dimension, used, count, limit);
    }

    private static void ValidateExtent(double extent)
    {
        if (!double.IsFinite(extent) || extent > int.MaxValue / 4d)
            throw new EffectOutputException("UnsupportedNativeStyleValues", "临时装饰外扩超出后端有限像素范围。");
    }

    private void ChargeMaterialValue(TextWrite write, MaterialValue? material, CancellationToken token)
    {
        switch (material)
        {
            case MaterialValue.PackageMaterial package:
                ChargePayload(write, package.Handle.Identity, package.Parameters, package.Uniforms, GraphTransformValues.Empty, 0, 0, token); break;
            case MaterialValue.GradientMaterial gradient:
                int count = gradient.Value.Stops.Length;
                ChargePayload(write, null, ParameterValues.Empty, GraphUniformValues.Empty, GraphTransformValues.Empty, 9 + 5L * count, 128L + 40L * count, token); break;
            default:
                ChargePayload(write, null, ParameterValues.Empty, GraphUniformValues.Empty, GraphTransformValues.Empty, material is null ? 0 : 4, 32, token); break;
        }
    }
    private void ChargePayload(TextWrite write, ResourceIdentity? identity, ParameterValues parameters,
        GraphUniformValues uniforms, GraphTransformValues transforms, long extraScalars, long extraBytes, CancellationToken token)
    {
        long scalars = 0, bytes = 256;
        void Add(long count, long size)
        {
            if (count > MaximumScalars - _scalars - scalars)
                throw Exceeded(write, "验证标量数", _scalars, scalars + count, MaximumScalars);
            if (size > MaximumBytes - _bytes - bytes)
                throw Exceeded(write, "验证字节数", _bytes, bytes + size, MaximumBytes);
            scalars += count; bytes += size;
        }
        void Text(string value) { Add(0, checked(24L + 2L * value.Length)); }
        Add(extraScalars, extraBytes);
        if (identity is not null) { Text(identity.PackageId); Text(identity.Revision); Text(identity.ExportId); }
        foreach (var pair in parameters.Entries)
        {
            token.ThrowIfCancellationRequested(); Text(pair.Key); Add(0, 64);
            switch (pair.Value)
            {
                case ParameterValue.Number number: Finite(number.Value); Add(1, 8); break;
                case ParameterValue.Whole: case ParameterValue.Toggle: case ParameterValue.Duration: Add(1, 8); break;
                case ParameterValue.Color color:
                    Finite(color.Value.Red); Finite(color.Value.Green); Finite(color.Value.Blue); Finite(color.Value.Alpha); Add(4, 32); break;
                case ParameterValue.Choice choice: Text(choice.Value); break;
                case ParameterValue.Text text: Text(text.Value); break;
                case ParameterValue.Asset asset:
                    Text(asset.Value.Identity.PackageId); Text(asset.Value.Identity.Revision); Text(asset.Value.Identity.ExportId); break;
                case ParameterValue.Curve curve:
                    switch (curve.Value)
                    {
                        case CurveValue.Easing: Add(1, 8); break;
                        case CurveValue.CubicBezier bezier:
                            Finite(bezier.First.X); Finite(bezier.First.Y); Finite(bezier.Second.X); Finite(bezier.Second.Y); Add(4, 32); break;
                        case CurveValue.ControlPoints control:
                            Add(2L * control.Points.Length, checked(16L * control.Points.Length));
                            foreach (var point in control.Points) { token.ThrowIfCancellationRequested(); Finite(point.X); Finite(point.Y); }
                            break;
                        default: throw Invalid("未知曲线值。");
                    }
                    break;
                default: throw Invalid("未知参数值。");
            }
        }
        // 单项原始写入直接计费，图和临时层仍逐项计费完整快照。
        if (write is TextWrite.MaterialUniform uniform)
            ChargeUniform(uniform.NodeId, uniform.Name, uniform.Value);
        else
            foreach (var pair in uniforms.Values) ChargeUniform(pair.Key.NodeId, pair.Key.Name, pair.Value);

        void ChargeUniform(string nodeId, string name, UniformValue value)
        {
            token.ThrowIfCancellationRequested(); Text(nodeId); Text(name); Add(0, 96);
            if (value.Image is { } image)
            {
                Text(image.Identity.PackageId); Text(image.Identity.Revision); Text(image.Identity.ExportId);
                Add(1, 8);
                return;
            }
            int components = value.Kind switch
            {
                UniformValueKind.Float or UniformValueKind.Int => 1, UniformValueKind.Float2 => 2,
                UniformValueKind.Float3 => 3, UniformValueKind.Float4 or UniformValueKind.Color => 4,
                UniformValueKind.Matrix3x3 => 9, _ => throw Invalid("未知 uniform 类型。"),
            };
            int length = value.ArrayLength ?? 1;
            if (length <= 0) throw Invalid("uniform 数组长度必须为正。");
            long count = (long)length * components;
            Add(count, 8L * count);
            bool integer = value.Kind == UniformValueKind.Int;
            if (integer ? value.Integers.Length != count || !value.Numbers.IsEmpty : value.Numbers.Length != count || !value.Integers.IsEmpty)
                throw Invalid("uniform 值自身的类型或数组形状不一致。");
            foreach (double number in value.Numbers)
            {
                token.ThrowIfCancellationRequested(); float native = (float)number;
                if (!double.IsFinite(number) || !float.IsFinite(native) || number != 0 && native == 0)
                    throw new EffectOutputException("ShaderUniformNativeRange", "uniform 值超出固定 float32 范围或非零下溢。");
            }
        }
        foreach (var pair in transforms.Values)
        {
            token.ThrowIfCancellationRequested(); Text(pair.Key); Add(10, 160);
            // GraphTransformValue already owns intrinsic finite/native/inverse and
            // nonempty bounds validation. Real node identity is final-binding work.
            if (pair.Value is null) throw Invalid("Transform 覆盖不能为空。");
        }
        _scalars += (int)scalars; _bytes += bytes;
    }
    private static void Finite(double value)
    { if (!double.IsFinite(value)) throw Invalid("图参数值必须有限。"); }
    private static EffectOutputException Invalid(string message) => new("InvalidGraphBindingValue", message);
    private EffectOutputException Exceeded(TextWrite write, string dimension, long used, long requested, long limit)
    {
        string range = scope == Scope.Frame ? "整帧跨实例合成" : "单实例求值";
        string operation = write switch
        {
            TextWrite.Fill fill => $"SetFill({fill.State})",
            TextWrite.Strokes strokes => $"SetStrokes({strokes.State}, {strokes.Layers.Length} 层)",
            TextWrite.MaterialUniform uniform => $"SetMaterialUniform({uniform.Slot})",
            TextWrite.MaterialLayer layer => $"临时材质层 #{layer.Id} ({layer.Part}, {layer.State})",
            TextWrite.TransientGlow glow => glow.SlotId is not null ? "Glow" : glow.CrossFade ? "CrossFadeGlow" : "AddGlow",
            TextWrite.TransientShadow => "AddShadow",
            TextWrite.GraphBinding graph => $"图绑定 (阶段 {graph.Stage})",
            _ => write.GetType().Name,
        };
        string target = write.Target switch
        {
            TextTarget.Family family => $"字族 {family.Value.TokenId}，装载 {family.Value.BindingId}",
            TextTarget.Base basic => $"基础字 {basic.Value.TokenId}，装载 {basic.Value.BindingId}",
            TextTarget.Mark mark => $"标记 {mark.Value.NodeId}，提示 {mark.Value.CueId}，装载 {mark.Value.BindingId}",
            TextTarget.Line line => $"行 {line.Value.LineId}，装载 {line.Value.BindingId}",
            TextTarget.Group group => $"组 {group.Value.NodeId}",
            _ => write.Target.GetType().Name,
        };
        return EffectOutputException.GraphBudget(
            $"{range}的{dimension}超限，已用 {used}，本次申请 {requested}，上限 {limit}。操作 {operation}，目标 {target}。");
    }
}
