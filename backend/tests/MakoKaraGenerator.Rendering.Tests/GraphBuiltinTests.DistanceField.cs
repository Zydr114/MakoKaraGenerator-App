using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.TestSupport;
using static MakoKaraGenerator.TestSupport.EffectPackageGraphFixture;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class GraphBuiltinTests
{
    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public void 距离有符号并在最大距离截断且梯度与法线可复用(bool gpu)
    {
        var field = Builtin("DistanceField","input:shape","field");
        field["maxDistancePx"] = 3;
        var gradient = Builtin("Gradient","node:field","gradient");
        gradient["inputType"] = "distance";
        gradient["edge"] = "clamp";
        var normal = Builtin("NormalFromHeight","node:gradient","normal");
        normal["inputType"] = "vector2";
        normal["strength"] = 1;
        var probe = Node();
        probe["id"] = "result";
        probe["children"] = new JsonObject { ["d"]="node:field", ["g"]="node:gradient", ["n"]="node:normal" };
        var shader = EffectPackageShaderFixture.Program();
        shader["children"] = new JsonArray(new JsonObject { ["name"]="d", ["type"]="distance" },
            new JsonObject { ["name"]="g", ["type"]="vector2" }, new JsonObject { ["name"]="n", ["type"]="normal" });
        var plan = Plan(new(field,gradient,normal,probe),"""
            uniform float amount;
            uniform shader d; uniform shader g; uniform shader n;
            half4 main(float2 p) {
                float dist=d.eval(p).r;
                return half4(0.5+dist*amount*0.5,0.5+g.eval(p).r*0.5,n.eval(p).b,1);
            }
            """,shader);
        var pixels = Render(plan,gpu);
        Assert.InRange(R(pixels,0),222,224);
        Assert.InRange(R(pixels,3),142,144);
        Assert.InRange(R(pixels,4),111,113);
        Assert.InRange(R(pixels,5),79,81);
        Assert.InRange(R(pixels,7),31,33);
        Assert.Equal(0,pixels[(8*16+4)*4+1]);
        Assert.Equal(255,pixels[(8*16+11)*4+1]);
        Assert.InRange(pixels[(8*16+4)*4],179,181);
        Assert.Equal(255,pixels[(8*16+1)*4+3]);
    }

    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public void 缩放预览时相向笔画间的距离不会被插值抵消(bool gpu)
    {
        var field = Builtin("DistanceField","input:shape","field");
        field["maxDistancePx"] = 32;
        var probe = Node();
        probe["id"] = "result";
        probe["children"] = new JsonObject { ["d"]="node:field" };
        var shader = EffectPackageShaderFixture.Program();
        shader["children"] = new JsonArray(new JsonObject { ["name"]="d", ["type"]="distance" });
        var plan = Plan(new(field,probe),"""
            uniform float amount;
            uniform shader d;
            half4 main(float2 p) { return half4(max(0.,d.eval(p).r)*amount*0.5,0,0,1); }
            """,shader);
        var pixels = Render(plan, gpu, density: 2d/3, drawMask: (canvas, paint) =>
        {
            canvas.DrawRect(new(2,0,4,16),paint);
            canvas.DrawRect(new(12,0,14,16),paint);
        });
        // 中间两个像素距最近笔画均为 3.5 个实际像素，即 5.25 个逻辑像素。
        Assert.InRange(R(pixels,7),164,170);
        Assert.InRange(R(pixels,8),164,170);
    }

    [Fact]
    public void 距离场展开后真实节点计入预算()
    {
        var field = Builtin("DistanceField","input:shape","field");
        field["maxDistancePx"] = 32;
        var nodes = new JsonArray();
        for (int i = 0; i < 4; ++i)
        {
            var another = field.DeepClone();
            another["id"] = FormattableString.Invariant($"field{i}");
            nodes.Add(another);
        }
        nodes.Add(Builtin("Upsample"));
        Assert.Equal("GraphPassBudgetExceeded", Assert.Throws<EffectPackageException>(()=>Plan(nodes)).Code);
    }
}
