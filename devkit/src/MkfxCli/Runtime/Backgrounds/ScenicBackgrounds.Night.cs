using System.Numerics;

namespace MakoKaraGenerator.MkfxCli.Runtime;

internal static partial class ScenicBackgrounds
{
    private static Vector3 NightStars(float u, float v, float cells, float density)
    {
        float x = u * (16f / 9) * cells, y = v * cells;
        int i = (int)x, j = (int)y;
        float value = Hash(i, j + 370);
        if (value >= density) return default;

        float dx = x - i - .15f - .7f * Hash(i + 93, j), dy = y - j - .15f - .7f * Hash(i, j - 574);
        float r2 = (dx * dx + dy * dy) / (cells * cells);
        float power = 1 - value / density;
        power *= power;
        float shine = (24 + 155 * power) * MathF.Exp(-r2 * 2.4e6f / (.44f + power));
        if (power > .84f && cells < 60)
            shine += (power - .84f) * 315 * MathF.Exp(-r2 * (140000 - power * 67000))
                + 40 * MathF.Exp(-2800000 * MathF.Abs(dx * dy) / (cells * cells) - r2 * 30000);
        return shine * Mix(new Vector3(.62f, .75f, 1), new Vector3(1, .86f, .7f), Hash(i - 12, j));
    }

    internal static Vector3 PolarLights(float u, float v)
    {
        float ridge = .91f - .135f * MathF.Abs(u - .54f) - .19f * Fbm(8 * u, 144, 8);
        if (v > ridge)
        {
            float edge = 1f - Fbm(14 * u, 52, 7) * .13f - .076f * MathF.Abs(2 * u - 1);
            edge -= .024f * Noise(730 * u, 701);
            if (v > edge) return new Vector3(4, 8, 20);
            float ice = Smooth(.47f, .78f, Fbm(47 * u + 16 * v, 22 * v, 5) - (v - ridge) * 3);
            float shade = Smooth(.052f, .01f, v - ridge);
            return Mix(new Vector3(12, 20, 38), new Vector3(22, 33, 54) + ice * new Vector3(69, 86, 94), shade);
        }

        Vector3 sky = Mix(new Vector3(6, 10, 33), new Vector3(64, 82, 118), v * v * 1.4f);
        sky += NightStars(u, v, 49, .48f);
        for (int k = 0; k < 3; k++)
        {
            float x = u + (.5f - u) * (.12f * v) + .09f * v + 13 * k;
            float fold = .16f * MathF.Sin(x * 6.4f + 1) + .08f * MathF.Sin(14 * x) + .17f * (Fbm(20 * x, 41) - .5f);
            float height = .37f + k * .123f + fold - v;
            float light = MathF.Exp(-MathF.Abs(height) * (height < 0 ? 29 : 5));
            float rays = .46f + .45f * Noise(106 * x + v, 52) + .26f * Noise(714 * x, 50);
            float intensity = (.14f + .86f * Noise(6 * x, 76)) * rays * (k == 1 ? 1 : .72f);
            sky += intensity * light * Mix(new Vector3(40, 203, 131), new Vector3(167, 58, 213),
                Smooth(.026f, .18f, height + .25f * Noise(4 * x, 34) - .11f));
        }
        return Vector3.Clamp(sky, Vector3.Zero, new Vector3(255));
    }

    internal static Vector3 MilkyWay(float u, float v)
    {
        float x = (u - .5f) * (16f / 9), y = v - .5f;
        float a = .74f * x - .67f * y, b = .67f * x + .74f * y;
        float warp = Fbm(5 * a + 22, 5 * b + 31, 6) - .5f;
        b += .28f * warp;
        float nebula = Fbm(19 * a, 21 * b + 12, 6);
        float width = .18f + .08f * nebula;
        float band = MathF.Exp(-b * b / (width * width));
        float dust = Fbm(48 * a, 62 * b + 4, 5);
        float lane = b + .16f * (nebula - .5f) + .042f * (dust - .5f);
        float core = MathF.Exp(-2.4f * (a + .34f) * (a + .34f) - 56 * b * b);
        float shadow = MathF.Exp(-lane * lane * 330) * Smooth(.12f, .62f, nebula + .5f * dust - .16f);
        float grain = Hash((int)(u * 1920), (int)(v * 1080));
        float cloud = (.06f + nebula * nebula + .26f * dust + .45f * warp) * (.74f + grain * .52f);
        Vector3 color = new Vector3(6, 9, 26) + new Vector3(10, 24, 37) * (v * v + .55f * warp);
        color += (1 - .93f * shadow) * cloud * (band * new Vector3(76, 92, 133) + core * new Vector3(197, 129, 55));
        color += NightStars(u, v, 41, .58f) + NightStars(u, v, 119, .14f + .45f * band);
        return Vector3.Clamp(color, Vector3.Zero, new Vector3(255));
    }

    internal static Vector3 LanternBokeh(float u, float v)
    {
        float sx = (u - .795f) * (16f / 9), sy = v - .414f;
        float glow = MathF.Exp(-5 * sx * sx - 20 * sy * sy);
        float sun = Smooth(.008f, .0015f, sx * sx + sy * sy);
        Vector3 color = Mix(new Vector3(54, 29, 62), new Vector3(193, 87, 42), Smooth(0, .54f, v));
        color += glow * new Vector3(88, 85, 44) + sun * new Vector3(22, 65, 50);
        color += (Fbm(4 * u, 22 * v, 3) - .5f) * new Vector3(35, 24, 18);
        for (int k = 0; k < 3; k++)
        {
            float x = u * (42 - 13 * k) + k * 63;
            float mask = 0;
            for (int i = (int)x - 1; i <= (int)x + 1; i++)
            {
                float h = .57f + .117f * k - .21f * Hash(i, k + 17);
                float distance = MathF.Abs(x - (i + .5f));
                float crown = Smooth(.4f, .02f, distance) * .13f * MathF.Max(0, Hash(i, k + 75) - .72f);
                mask += Smooth(.72f, .28f, distance) * Smooth(h - .028f, h + .028f, v + crown);
            }
            color = Mix(color, new Vector3(24, 14, 27) + (2 - k) * new Vector3(32, 14, 7), mask * (.96f - glow * .38f));
        }

        // 灯火集中在左下与底边，给交错双行的下行留出暗部。
        float brightness = 1 - .68f * Smooth(.12f, .42f, u) * Smooth(.94f, .72f, v);
        for (int k = 0; k < 4; k++)
        {
            float scale = 23f / (1 << k);
            float horizon = .48f + k * .029f;
            if (v < horizon - .58f / scale) continue;
            float x = u * (16f / 9) * scale + 62 * k, y = v * scale + k * 27;
            for (int i = (int)x - 1; i <= (int)x + 1; i++)
            for (int j = (int)y - 1; j <= (int)y + 1; j++)
            {
                float seed = Hash(i + 541, j);
                if (seed > .50f - .048f * k) continue;
                float dy = y - j - Hash(i, j + 987), dx = x - i - Hash(i, j);
                float height = v - dy / scale;
                if (height < horizon || dx * dx + dy * dy > .34f) continue;
                float radius = .19f + .31f * Hash(i - 512, j);
                // 越靠近画面边缘，散景光斑沿径向压得越扁。
                float stretch = (u - .5f) * dx + (v - .5f) * dy;
                dx += .78f * stretch * (u - .5f);
                dy += .78f * stretch * (v - .5f);
                float r = MathF.Sqrt(dx * dx + dy * dy) / radius;
                float disc = Smooth(1.14f, .85f, r) * (.73f + r * r * .64f);
                float bloom = .25f * Smooth(1.15f, 0, r);
                float tint = Hash(i, j - 42);
                Vector3 light = tint > .91f ? new Vector3(60, 122, 148)
                    : Mix(new Vector3(239, 58, 8), new Vector3(246, 209, 100), tint);
                color += light * (brightness * (disc + bloom) * (.14f + seed * 1.13f));
            }
        }
        float vignette = 1 - .46f * ((u - .5f) * (u - .5f) + (v - .5f) * (v - .5f));
        return Vector3.Clamp(color * vignette, Vector3.Zero, new Vector3(255));
    }
}
