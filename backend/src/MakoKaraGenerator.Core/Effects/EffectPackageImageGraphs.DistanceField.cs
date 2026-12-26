using Kind = MakoKaraGenerator.Core.Effects.ShaderSurfaceKind;

namespace MakoKaraGenerator.Core.Effects;

public static partial class EffectPackageImageGraphs
{
    private sealed partial class Builtins
    {
        // 由原始覆盖的 0.5 等值线播种。传递相对向量而非绝对坐标，避免大画布吃掉 FP16 的小数精度。
        // RG 为最近边界的相对偏移，B 标明有效性。空白区域不会把纹理外的零误当成种子。
        private const string Seed = """
            float alpha=src.eval(p).a;
            float2 best=float2(0);
            float score=2.0;
            for (int i=0;i<4;++i) {
                float2 d=i==0?float2(1,0):(i==1?float2(-1,0):(i==2?float2(0,1):float2(0,-1)));
                float neighbor=src.eval(p+d).a;
                if ((neighbor>=0.5)!=(alpha>=0.5)) {
                    float t=(0.5-alpha)/(neighbor-alpha);
                    if (t<score) { score=t; best=d*t; }
                }
            }
            return score>1.0 ? half4(0) : half4(best,1,1);
            """;

        // Jump flooding，步长每轮减半，再额外以 1px 修正一次。每轮上限 9 次取样；
        // 使用标准图节点，预算按展开后的真实 pass 数和同时存活的纹理计。
        private static string Jump(int step) => $$"""
            float score=1e6;
            float2 best=float2(0);
            for (int j=-1;j<=1;++j) {
                for (int i=-1;i<=1;++i) {
                    float2 delta=float2(i,j)*{{F(step)}};
                    float4 v=src.eval(p+delta);
                    if (v.b>0.5) {
                        float2 candidate=delta+v.rg/v.b;
                        float d=dot(candidate,candidate);
                        if (d<score) { score=d; best=candidate; }
                    }
                }
            }
            return score>500000.0 ? half4(0) : half4(best,1,1);
            """;

        private ImageGraphNode.RuntimeShader DistanceField(string id, GraphReference coverage, GraphNodeBounds bounds, int maxDistance)
        {
            string previous = Intermediate();
            nodes.Add(Pass(previous, bounds, coverage, Kind.Coverage, Kind.Normal, Seed));
            int jump = 1;
            while (jump * 2 <= maxDistance) jump *= 2;
            while (jump >= 1)
            {
                Iterate(jump);
                jump /= 2;
            }
            Iterate(1);
            return Pass(id, FixedBounds(0, bounds.Edge), GraphReference.Node(previous), Kind.Normal, Kind.Distance, $$"""
                float4 v=src.eval(p);
                float d=v.b>0.5?min(length(v.rg),{{F(maxDistance)}}):{{F(maxDistance)}};
                return half4(aux.eval(p).a>=0.5 ? -d : d,0,0,1);
                """, secondary: coverage, secondaryKind: Kind.Coverage);

            void Iterate(int step)
            {
                string next = Intermediate();
                nodes.Add(Pass(next, FixedBounds(Math.Sqrt(2)*step, bounds.Edge), GraphReference.Node(previous),
                    Kind.Normal, Kind.Normal, Jump(step)));
                previous = next;
            }
        }

        private ImageGraphNode.RuntimeShader Derivative(string id, GraphReference input, GraphNodeBounds bounds, Kind height, double? strength)
        {
            string gradient = height == Kind.Vector2 ? "float2 grad=src.eval(p).rg;" : """
                float dx=float(src.eval(p+float2(1,0)).r)-float(src.eval(p-float2(1,0)).r);
                float dy=float(src.eval(p+float2(0,1)).r)-float(src.eval(p-float2(0,1)).r);
                float2 grad=0.5*float2(dx,dy);
                """;
            return strength is double scale
                ? Pass(id, bounds, input, height, Kind.Normal, gradient + $" return half4(normalize(float3(-grad*{F(scale)},1)),1);")
                : Pass(id, bounds, input, height, Kind.Vector2, gradient + " return half4(grad,0,1);");
        }
    }
}
