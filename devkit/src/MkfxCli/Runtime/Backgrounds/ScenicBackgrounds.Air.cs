using System.Numerics;

namespace MakoKaraGenerator.MkfxCli.Runtime;

internal static partial class ScenicBackgrounds
{
    internal static Vector3 MistValley(float u, float v)
    {
        var mist = new Vector3(225, 236, 232);
        float distance = new Vector2((u - .69f) * 1.778f, v - .234f).Length();
        float veil = Fbm(5 * u, 21 * v, 5);
        float trees = Fbm(320 * u, 63 * v, 3);

        // 从前往后合成，已经被近景遮住的山脊无需继续采样。
        var color = Vector3.Zero;
        float visibility = 1;
        for (int i = 6; i >= 0; i--)
        {
            float z = i / 6f;
            float slope = (i % 2 == 0 ? u - .42f : .61f - u) * z;
            float ridge = .35f + .54f * z + .68f * slope;
            float range = .43f - .23f * z;
            if (v < ridge - .5f * range - .02f) continue;
            ridge += (.5f - Fbm(u * (7 - 4 * z), 36 + 17 * i, 7)) * range;
            float depth = v - ridge + .033f * z * (trees - .5f);
            if (depth < -.002f) continue;

            float forest = Fbm(25 * u + 9 * v, 11 * v + i) + trees - 1;
            var rock = Mix(new Vector3(167, 187, 199), new Vector3(18, 57, 71), z);
            rock += new Vector3(29, 34, 26) * (forest * z + .44f * MathF.Exp(-5 * distance));
            float fog = Smooth(-.04f, .23f, depth + .18f * (veil - .5f)) * (.88f - z * z * .84f);
            float alpha = Smooth(-.002f, .002f, depth);
            color += Mix(rock, mist, fog) * (alpha * visibility);
            visibility *= 1 - alpha;
            if (visibility <= 0) return Vector3.Clamp(color, Vector3.Zero, new Vector3(255));
        }

        var sky = Mix(new Vector3(135, 182, 212), new Vector3(255, 231, 192), Smooth(-.08f, .42f, v));
        sky = Mix(sky, new Vector3(255, 242, 208), .84f * MathF.Exp(-4 * distance));
        sky = Mix(sky, new Vector3(255, 255, 241), Smooth(.054f, .051f, distance));
        sky = Mix(sky, new Vector3(255, 251, 238), .55f * Smooth(.42f, .83f, veil));
        return Vector3.Clamp(color + sky * visibility, Vector3.Zero, new Vector3(255));
    }

    internal static Vector3 ForestRays(float u, float v)
    {
        float x = u - .76f, y = v - .13f;
        float glow = MathF.Exp(-3.7f * new Vector2(x * 1.55f, y).Length());
        float leaves = Fbm(52 * u, 77 * v, 4);
        float grove = Fbm(8 * u, 7 * v);
        float path = Fbm(19 * u, 130 * v);
        var color = Mix(new Vector3(65, 105, 95), new Vector3(244, 236, 166), .38f + .62f * glow);

        for (int i = 0; i < 5; i++)
        {
            float z = i * .25f;
            float cell = (u + x * .09f * v + .004f * (grove - .5f)) * (26 - i * 5.6f) + i * 9.8f;
            int id = (int)MathF.Floor(cell);
            cell += .021f * (Noise(id + 13 * i, 5 * v) - .5f);
            float offset = cell - id - .25f - .5f * Hash(id, i)
                + (v - .5f) * (.25f - .5f * Hash(id, i + 8));
            float width = (.035f + .071f * Hash(id, i + 4)) * (.65f + v * .56f);
            float edge = MathF.Abs(offset) - width;
            float fork = .52f - v + .28f * (Hash(id, i + 2) - .5f);
            float branch = MathF.Abs(offset + .05f * (grove - leaves * .15f)
                - fork * (Hash(i, id) < .5f ? -1 : 1)) - .47f * width;
            edge = MathF.Min(edge, branch + .25f * MathF.Max(0, fork - .10f) + MathF.Max(0, -fork));
            float baseY = .70f + z * .21f - .44f * x * x + .045f * (path - .5f);
            float ground = Smooth(-.016f, .012f, v - baseY);
            edge -= .039f * Smooth(baseY - .11f, baseY + .04f, v);
            float canopy = .46f - z * .30f + .54f * (grove - .5f) + .50f * (leaves - .5f)
                - .25f * glow + .08f * (Noise(u * 21, 7 * i) - .5f);
            float crown = .16f - MathF.Abs(fork - .24f) - .44f * branch + .28f * (leaves - .57f);
            float foliage = Smooth(-.04f, .04f, MathF.Max(canopy - v, crown));
            float trunk = Smooth(.012f, -.007f, edge) * Smooth(baseY + .055f, baseY, v);
            var bark = Mix(new Vector3(86, 113, 98), new Vector3(9, 19, 25), z);
            float rim = Smooth(-.025f, .005f, edge) * Smooth(.01f, -.02f, offset * x);
            bark += new Vector3(100, 69, 27) * (rim * glow + ground * (.25f + path - grove));
            var green = new Vector3(53, 80, 21) * ((leaves + grove - .58f) * (1 - trunk));
            color = Mix(color, bark + green, MathF.Max(trunk, MathF.Max(foliage, ground)));
        }

        float ray = (x + .012f) / MathF.Max(.05f, v - .041f);
        float shafts = Fbm(ray * 5, 83, 5) * .68f + .32f * Noise(ray * 31, 11);
        float sun = glow + Smooth(.62f, .88f, leaves) * glow * 1.6f;
        float light = Smooth(.22f, .85f, shafts) * Smooth(.12f, .27f, v) * Smooth(.99f, .34f, v);
        color += new Vector3(248, 202, 99) * (sun * .66f + light * (.18f + .68f * glow));
        // 保留树冠处的高光，让光束在到达林下之前逐渐衰减。
        float exposure = 1 - .32f * Smooth(.08f, .52f, v);
        return Vector3.Clamp(color * exposure, Vector3.Zero, new Vector3(255));
    }

    internal static Vector3 CloudSea(float u, float v)
    {
        float x = u - .74f;
        float distance = new Vector2(1.778f * x, v - .35f).Length();
        float glow = MathF.Exp(-3.9f * distance);
        var color = Vector3.Zero;
        float visibility = 1;

        // 近处的云层遮住后面云层的背光面。
        float curl = v > .34f ? Fbm(u * 25, v * 33, 5) : 0;
        float scale = MathF.Pow(1.34f, 8);
        for (int i = 8; i >= 0; i--, scale /= 1.34f)
        {
            float z = i / 8f;
            float h = (v - .34f) / scale;
            if (h < .013f) continue;
            float p = (u - .35f) * 42 / scale + 13 * i + .29f * curl;
            float q = h * 17 + 36 * i + .26f * curl;
            float density = Fbm(p, q, 6) + .13f * (curl - .5f);
            float height = density * .083f + h - .105f;
            if (height < -.003f) continue;

            float facing = density - Fbm(p - .21f * x, q - .105f, 5);
            float light = Smooth(.056f, -.014f, height - .10f * facing);
            var shadow = Mix(new Vector3(200, 108, 135), new Vector3(56, 50, 107), z);
            shadow += new Vector3(120, 64, 40) * (glow + facing + .27f * (curl - .5f));
            var bright = Mix(new Vector3(255, 172, 132), new Vector3(255, 238, 155), glow);
            var cloud = Mix(shadow, bright, light * (1 - .44f * z));
            float alpha = Smooth(-.003f, .003f, height);
            color += cloud * (alpha * visibility);
            visibility *= 1 - alpha;
            if (visibility <= 0) return Vector3.Clamp(color, Vector3.Zero, new Vector3(255));
        }

        var sky = Mix(new Vector3(97, 90, 154), new Vector3(255, 147, 113), Smooth(-.05f, .44f, v));
        float high = Fbm(6 * u, 22 * v + .43f * MathF.Sin(10 * u), 6);
        sky = Mix(sky, new Vector3(255, 176, 149), Smooth(.48f, .85f, high));
        sky = Mix(sky, new Vector3(255, 223, 141), .96f * glow);
        sky = Mix(sky, new Vector3(255, 250, 213), Smooth(.065f, .061f, distance));
        return Vector3.Clamp(color + sky * visibility, Vector3.Zero, new Vector3(255));
    }
}
