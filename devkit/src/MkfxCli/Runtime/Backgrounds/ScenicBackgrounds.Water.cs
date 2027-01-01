using System.Numerics;
using static System.MathF;

namespace MakoKaraGenerator.MkfxCli.Runtime;

internal static partial class ScenicBackgrounds
{
    internal static Vector3 MoonRipples(float u, float v)
    {
        const float horizon = .285f;
        float x = u - .746f;
        if (v < horizon)
        {
            float r = new Vector2(x * 1.778f, v - .128f).Length();
            var sky = Mix(new Vector3(6, 15, 45), new Vector3(54, 101, 151), v / horizon);
            sky += new Vector3(110, 146, 162) * Exp(-8 * r);
            sky += new Vector3(43, 57, 72) * Smooth(.49f, .77f, Fbm(u * 5, v * 31));
            float star = Hash((int)(u * 1152), (int)(v * 648));
            sky += new Vector3(114) * (Smooth(.998f, 1, star) * Smooth(.24f, .04f, v));
            if (r < .053f)
            {
                var moon = new Vector3(243, 252, 255) - new Vector3(13) * Fbm(68 * u, 38 * v);
                sky = Mix(sky, moon, Smooth(.053f, .05f, r));
            }
            sky += new Vector3(23, 27, 30) * (Smooth(.12f, .054f, r) * Smooth(.05f, .054f, r));
            float ridge = horizon - (.02f + .18f * Abs(x)) * Fbm(9 * u, 19, 6);
            sky = Mix(sky, new Vector3(17, 43, 78), Smooth(ridge, ridge + .003f, v));
            return Vector3.Min(sky, new Vector3(255));
        }

        // 靠近地平线时压缩波纹间距。
        float d = (v - horizon) / (1 - horizon);
        float s = x * 25 / (.27f + d), t = Log(1 + 11 * d) * 37;
        t += 1.8f * Noise(s * .34f, t * .28f);
        float swell = Noise(s, t);
        float wave = .58f * swell + .28f * Noise(s * 2.7f, t * 2.5f) + .14f * Noise(s * 7, t * 6);
        float light = Exp(-Abs(x) / (.065f + .18f * d));
        var sea = Mix(new Vector3(23, 61, 103), new Vector3(3, 13, 37), Sqrt(d));
        sea += new Vector3(22, 52, 72) * (wave - .41f + light * .33f);
        float glitter = Smooth(.73f, .87f, wave + light * .28f);
        sea += new Vector3(129, 167, 184) * (glitter * light * (1.1f - .46f * d));
        return Vector3.Clamp(sea, Vector3.Zero, new Vector3(255));
    }

    internal static Vector3 Lagoon(float u, float v)
    {
        float x = u * 15, y = v * 8.44f;
        float sand = Fbm(x * .31f, y * .31f, 5);
        float depth = Smooth(.08f, 1.2f, u * .66f + v * .48f + (sand - .5f) * .55f);
        var water = Mix(new Vector3(98, 181, 168), new Vector3(16, 146, 157), Smooth(0, .59f, depth));
        water = Mix(water, new Vector3(3, 49, 91), Smooth(.45f, 1, depth));
        water += new Vector3(26, 36, 38) * (sand - .5f);
        float ripples = Sin(37 * y + 11 * x + 14 * sand + 6 * Noise(x, y * 1.9f));
        water += new Vector3(5) * ((1 - depth) * ripples);

        // 到最近两个折射点的距离差越小，焦散线越亮。
        float px = x + 1.34f * Fbm(x * .86f, y * .86f, 3);
        float py = y + 1.34f * Fbm(x * .86f + 8, y * .86f, 3);
        float edge = WaterCaustic(px, py);
        float caustic = Smooth(.08f, 0, edge) + .42f * Smooth(.31f, 0, edge);
        float second = WaterCaustic(.9f * px + .6f * py, .9f * py - .6f * px + 13);
        caustic += .45f * Smooth(.12f, 0, second);
        float power = (.8f - depth * .71f) * (.15f + .85f * Noise(x * 1.7f, y * 1.7f));
        water = Mix(water, new Vector3(215, 255, 241), Clamp01(caustic * power));
        return Vector3.Max(water, Vector3.Zero);
    }

    private static float WaterCaustic(float px, float py)
    {
        int ix = (int)Floor(px), iy = (int)Floor(py);
        float first = 9, second = 9;
        for (int i = ix - 1; i <= ix + 1; i++)
        for (int j = iy - 1; j <= iy + 1; j++)
        {
            float dx = px - i - .08f - .84f * Hash(i, j);
            float dy = py - j - .08f - .84f * Hash(i, j + 71);
            float dist = dx * dx + dy * dy;
            second = Min(second, Max(first, dist));
            first = Min(first, dist);
        }
        return Sqrt(second) - Sqrt(first);
    }

    // 圆心用归一化坐标，半径以画面高度为单位，荷叶角度用弧度。
    private static readonly Vector3[] WaterRings =
    [
        new(.22f, .32f, .155f), new(.34f, .47f, .063f), new(.51f, .18f, .097f),
        new(.66f, .69f, .196f), new(.78f, .55f, .089f), new(.36f, .85f, .127f),
        new(.56f, .59f, .055f), new(.86f, .92f, .095f), new(.06f, .58f, .064f)
    ];

    private static readonly Vector4[] WaterPads =
    [
        new(.032f, .944f, .177f, -.75f), new(.021f, .732f, .092f, .91f),
        new(.159f, 1.008f, .091f, -1.5f), new(.131f, .846f, .073f, .31f),
        new(.985f, .043f, .174f, 1.85f), new(.824f, -.015f, .119f, .62f),
        new(.92f, .204f, .082f, 2.55f), new(1.009f, .33f, .062f, -2.42f)
    ];

    internal static Vector3 RainPond(float u, float v)
    {
        float rings = 0;
        foreach (var drop in WaterRings)
        {
            var p = new Vector2((u - drop.X) * 1.778f, v - drop.Y);
            float r = p.Length();
            if (r > drop.Z + .012f) continue;
            float a = drop.Z - r;
            float phase = a * (249 + 268 * drop.Z + 80 * drop.X) + .18f * Noise(178 * u, 100 * v);
            float slope = Cos(phase) + .49f * Cos(phase * 2);
            rings += slope * Smooth(-.008f, .004f, a) * Smooth(.075f, 0, a)
                * (.36f + .64f * Abs((p.Y + .4f * p.X) / (r + .001f)));
        }
        float x = u * 9, y = v * 6 + .15f * rings;
        y += .38f * Fbm(x * 1.5f, y * 7, 3);
        float leaves = Fbm(x, y, 6);
        float sky = Smooth(.53f, .075f, Abs(u + v * .45f - .73f) + .53f * (leaves - .5f));
        var pond = Mix(new Vector3(11, 51, 42), new Vector3(68, 126, 124), sky);
        float canopy = Smooth(.3f, .62f, Fbm(x * 2.8f, y * 3.4f) + .5f * leaves - .25f);
        pond += (new Vector3(28, 36, 17) * (canopy - .51f)
                + new Vector3(40, 63, 38) * (leaves - .51f)) * (1 - .68f * sky);
        pond += new Vector3(48, 58, 54) * rings;
        foreach (var pad in WaterPads)
        {
            var p = new Vector2((u - pad.X) * 1.778f, v - pad.Y) / pad.Z;
            float r = p.Length();
            if (r > 1.25f) continue;
            float angle = Atan2(p.Y, p.X) - pad.W;
            float edge = 1 - r + .018f * Sin(8 * angle) + .009f * Sin(23 * angle);
            edge = Min(edge, (.978f - Cos(angle)) * 4);
            pond *= 1 - .6f * Smooth(-.21f, .01f, edge);
            float vein = Smooth(.95f, 1, Cos(15 * angle + .72f * r));
            float hue = .30f + .26f * r + .18f * Fbm(7 * p.X, 7 * p.Y)
                - .24f * p.Y + .09f * vein + .12f * Sin(6 * pad.W);
            var leaf = Mix(new Vector3(25, 73, 39), new Vector3(143, 181, 76), hue);
            leaf += new Vector3(43, 54, 39) * Smooth(.054f, 0, edge);
            pond = Mix(pond, leaf, Smooth(-.014f, .014f, edge));
        }
        return Vector3.Clamp(pond, Vector3.Zero, new Vector3(255));
    }
}
