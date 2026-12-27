namespace MakoKaraGenerator.Scripting.V2;

public sealed partial class TextOutput
{
    /// <summary>在最终平面几何上追加局部变换，调用 B 时累计为 B × A。子级在父级之前执行。</summary>
    public void AppendTransform3D(TextTarget target, Transform3D transform)
    {
        Require(target, CapabilityNames.Transform25D);
        if (!transform.IsValid) throw new EffectOutputException("InvalidTransform3D", "默认变换无效。");
        if (transform != Transform3D.Identity && _tokenGeometry.TryGetValue(target, out var geometry)
            && !geometry.CanTransformIndependently)
            throw new EffectOutputException(geometry.DiagnosticCode ?? "UnsupportedGlyphPartition", "共享字簇不能独立投影。");
        _writes.Add(new TextWrite.Transform3D(target, transform));
    }

    /// <summary>为组及其后代指定相机。嵌套时最近的相机生效；同组按写入顺序覆盖。</summary>
    public void SetCamera(GroupTarget group, Camera25D camera)
    {
        ArgumentNullException.ThrowIfNull(group);
        var target = new TextTarget.Group(group);
        Require(target, CapabilityNames.Transform25D);
        if (!camera.IsValid) throw new EffectOutputException("InvalidCamera25D", "默认相机无效。");
        _writes.Add(new TextWrite.Camera(target, camera));
    }
}

public abstract partial record TextWrite
{
    /// <summary>有序文字平面变换。</summary>
    public sealed record Transform3D : TextWrite
    {
        internal Transform3D(TextTarget target, V2.Transform3D value) : base(target) { Value = value; }
        /// <summary>追加的变换。</summary>
        public V2.Transform3D Value { get; }
    }

    /// <summary>指定真实组的相机。</summary>
    public sealed record Camera : TextWrite
    {
        internal Camera(TextTarget.Group target, Camera25D value) : base(target) { Value = value; }
        /// <summary>覆盖后的相机值。</summary>
        public Camera25D Value { get; }
    }
}
