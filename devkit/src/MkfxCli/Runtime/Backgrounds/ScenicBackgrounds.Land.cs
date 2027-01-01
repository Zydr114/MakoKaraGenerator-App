using System.Numerics;
using static System.MathF;

namespace MakoKaraGenerator.MkfxCli.Runtime;

internal static partial class ScenicBackgrounds
{
    // 沙丘断面的一侧迎光，另一侧从脊线开始陡然变暗，近处再叠加风成细纹。
    internal static Vector3 WindDunes(float u, float v)
    {
        float haze = Fbm(u * 5, v * 22);
        var color = Mix(new Vector3(61, 131, 159), new Vector3(255, 226, 183), Smooth(-.09f, .48f, v));
        color += new Vector3(47, 37, 32) * (Smooth(.56f, .84f, haze) + .45f * u);
        if (v < .28f) return color;

        for (int i = 0; i < 6; i++)
        {
            float z = i / 5f;
            float phase = u * (18 - 13 * z) + 8.1f * i;
            float side = Sin(phase);
            float edge = .402f + .449f * z * z + (.047f + .098f * z) * side
                + (.04f + .029f * z) * Sin(1.64f * phase) + .009f * (haze - .5f);
            float d = v - edge;
            if (d < -.003f) continue;
            float crest = Cos(phase) + .54f * Cos(1.64f * phase) + d * 5;
            float light = Smooth(-.12f, .09f, crest);
            var shade = Mix(new Vector3(192, 118, 85), new Vector3(101, 42, 53), z);
            var sand = Mix(shade, new Vector3(248, 162, 79), light);
            sand += new Vector3(25, 46, 45) * (Exp(-d * 15) - 2.4f * d);
            sand = Mix(new Vector3(246, 201, 153), sand, .30f + .70f * z);
            color = Mix(color, sand, Smooth(-.002f, .002f, d));
        }
        float ripple = Sin(510 * v + 62 * u + 15 * Sin(9 * u + 6 * v) + 14 * haze);
        return color + new Vector3(7, 5, 5) * (ripple * Smooth(.65f, 1, v));
    }

    internal static Vector3 SnowPines(float u, float v)
    {
        static float Hill(float u, int i, float z) => .65f + z * .405f - (.12f + .29f * z) * Abs(2 * u - 1)
            + .095f * (Noise(4 * u, i + 13) - .5f);

        float sky = Fbm(u * 4, v * 5);
        var color = Mix(new Vector3(30, 50, 95), new Vector3(224, 191, 215), v + .28f * (sky - .5f));
        for (int i = 0; i < 4; i++)
        {
            float z = i / 3f;
            float hill = Hill(u, i, z);
            float cells = 102 - 94 * z;
            float p = u * cells + 11.25f * i;
            int k = (int)p;
            // 树干以各自的落点为准，枝条不随坡度倾斜。
            float x = p - k - .5f + .08f * (Hash(k, i + 20) - .5f);
            float center = u - x / cells;
            float baseY = Hill(center, i, z);
            float height = (.079f + z * z * .48f) * (.36f + .64f * Hash(k, i));
            float t = (v - baseY) / height + 1;
            if (t < 0 && v < hill - .08f) continue;
            float dx = Abs(x);
            float needle = Noise(320 * u, 370 * v) - .5f;
            float tier = t * (9 + 3 * Hash(k, i + 17)) - dx * 2.1f + .24f * needle;
            float branch = tier - Floor(tier);
            float radius = Sqrt(Max(0, t)) * (.13f + branch * .27f + .13f * needle);
            float shape = Max(Min(radius - dx, t), v - hill);
            var pine = Mix(new Vector3(147, 151, 186), new Vector3(11, 29, 58), z);
            pine += new Vector3(113, 118, 130) * Smooth(.31f, .0f, shape + .36f * branch - .12f * needle);
            color = Mix(color, pine, Smooth(0, .02f, shape));
            color = Mix(color, new Vector3(173, 192, 231), Smooth(hill - .08f, hill + .03f, v));
        }

        for (int i = 0; i < 3; i++)
        {
            float cells = 42 / (1 + 3.2f * i);
            float x = u * cells * 1.778f, y = v * cells;
            int px = (int)x, py = (int)y + i * 50;
            float flake = Hash(px, py);
            if (flake > .34f) continue;
            float dx = x - px - .2f - .6f * Hash(px + 1, py);
            float dy = y - Floor(y) - .2f - .6f * Hash(px, py + 1);
            float d = dx * dx + dy * dy;
            float softness = i == 2 ? 56 : 215;
            color = Mix(color, new Vector3(246, 252, 255), (.31f + flake) * Exp(-d * softness));
        }
        return color;
    }

    internal static Vector3 FireflyMeadow(float u, float v)
    {
        float mist = Fbm(7 * u, 4 * v, 5);
        float glow = Exp(-8 * ((u - .37f) * (u - .37f) + (v - .63f) * (v - .63f)));
        var color = Mix(new Vector3(5, 15, 37), new Vector3(12, 107, 99), glow * (.43f + mist));
        float grove = .75f - .26f * Abs(u - .4f) - .16f * Fbm(13 * u, 32, 6);
        color *= 1 - .65f * Smooth(grove - .03f, grove + .2f, v);

        // 暗处的草叶向同一侧弯曲，前景与远景用不同的高度和密度。
        if (v > .42f)
        {
            for (int i = 0; i < 5; i++)
            {
                float bend = (1 - v) * (1 - v);
                float cell = (u + bend * (.38f + .24f * Sin(14 * u + i))) * (210 - 31 * i) + 12.1f * i;
                int blade = (int)cell;
                float tip = .80f + i * .025f - .42f * Abs(u - .55f) + .21f * (Hash(blade, i) - .5f);
                float ink = Smooth(.045f, -.035f, Abs(cell - blade - .5f) - .84f * Max(0, v - tip));
                var grass = new Vector3(3, 37, 32) * (1.2f - .2f * i + .24f * Hash(blade, 12 + i));
                color = Mix(color, grass, ink * Smooth(tip, tip + .04f, v));
            }
        }
        for (int i = 0; i < 3; i++)
        {
            float cells = 16 / (1 + i * 1.4f);
            float x = u * cells * 1.778f, y = v * cells + i * 17;
            int a = (int)x, b = (int)y;
            float power = Hash(a, b);
            if (power < .66f) continue;
            float dx = x - a - .3f - .4f * Hash(a + 11, b);
            float dy = y - b - .3f - .4f * Hash(a, b - 21);
            float r2 = dx * dx + dy * dy;
            float level = (power - .66f) * 3 * Smooth(.02f, .67f, v);
            color += level * (new Vector3(137, 155, 18) * Exp(-r2 * 73) + new Vector3(245, 235, 134) * Exp(-r2 * 1800));
        }
        return color;
    }
}
