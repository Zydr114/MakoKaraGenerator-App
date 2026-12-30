namespace MakoKaraGenerator.Scripting.V2;

// 源空间左右边界。两端无界表示完整显示，空区域在渲染前排除；不在端点重复绘制亮带。
internal readonly record struct SweepMask(double Left, double Right, double Feather, bool Exclusive = false)
{
    internal static readonly SweepMask Full = new(double.NegativeInfinity, double.PositiveInfinity, 0);
    internal bool IsEmpty => Right <= Left;

    internal static SweepMask Create(SweepSample sample, SweepRegion region, double width, double feather)
    {
        if (!Enum.IsDefined(region)) throw new ArgumentOutOfRangeException(nameof(region));
        if (!(width > 0) || !float.IsFinite((float)width)) throw new ArgumentOutOfRangeException(nameof(width));
        if (feather < 0 || !float.IsFinite((float)feather)) throw new ArgumentOutOfRangeException(nameof(feather));
        if (region == SweepRegion.Full) return Full;
        if (!sample.IsActive)
        {
            bool done = sample.Coverage(default) == 1;
            return region == (done ? SweepRegion.Sung : SweepRegion.Unsung) ? Full : default;
        }

        double x = sample.Position.X;
        bool rtl = sample.Direction < 0;
        return region switch
        {
            SweepRegion.Sung or SweepRegion.Unsung => (region == SweepRegion.Sung) == rtl
                ? new(x, double.PositiveInfinity, feather, region == SweepRegion.Unsung)
                : new(double.NegativeInfinity, x, feather, region == SweepRegion.Unsung),
            SweepRegion.Front => new(x - width / 2, x + width / 2, feather),
            _ => (region == SweepRegion.BehindFront) == rtl ? new(x, x + width, feather) : new(x - width, x, feather),
        };
    }

    internal double At(double x) => IsEmpty ? 0 : Feather > 0
        ? Math.Clamp(.5 + Math.Min(x - Left, Right - x) / Feather, 0, 1)
        : (Exclusive ? x > Left && x < Right : x >= Left && x <= Right) ? 1 : 0;
}
