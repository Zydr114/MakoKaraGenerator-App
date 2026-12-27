namespace MakoKaraGenerator.Core.Effects;

public static partial class EffectPackageImageGraphs
{
    private sealed partial class Builtins
    {
        private static string Brightness(string threshold) => $$"""
            float luma=dot(c.rgb,float3(0.2126,0.7152,0.0722));
            c*=max(luma-{{threshold}}*c.a,0.0)/max(luma,0.000001);
            """;

        private static string Bloom(string threshold, string intensity, string step) => $$"""
            float4 glow=float4(0);
            for (int j=-2;j<=2;++j) {
                for (int i=-2;i<=2;++i) {
                    float4 c=src.eval(p+float2(i,j)*({{step}}*0.5));
                    {{Brightness(threshold)}}
                    glow+=c*(3.0-abs(float(i)))*(3.0-abs(float(j)));
                }
            }
            glow*={{intensity}}/81.0;
            float4 base=src.eval(p);
            return half4(min(float3(65504),glow.rgb+base.rgb),base.a+(1.0-base.a)*min(1.0,glow.a));
            """;

        private static string Blur(string direction, string radius) => $$"""
            float2 stepPx=({{direction}})*({{radius}}/8.0);
            float4 total=float4(0);
            for (int i=-8;i<=8;++i) { total+=src.eval(p+float(i)*stepPx); }
            return total/17.0;
            """;

        private static string Radial(string center, string radius) => $$"""
            float2 v=p-{{center}};
            float angle=min(3.14159265,{{radius}}/max(length(v),0.0001));
            float4 total=float4(0);
            for (int i=-8;i<=8;++i) {
                float a=float(i)*angle/8.0;
                total+=src.eval({{center}}+v*cos(a)+float2(-v.y,v.x)*sin(a));
            }
            return total/17.0;
            """;

        private static string Morphology(string op, int radius, string direction)
            => FormattableString.Invariant($$"""
                float a=src.eval(p).a;
                for (int i=-{{radius}};i<={{radius}};++i) {
                    a={{(op == "Dilate" ? "max" : "min")}}(a,src.eval(p+float2({{direction}})).a);
                }
                return half4(0,0,0,a);
                """);

        private static string ColorMatrix(double[] matrix)
        {
            string Row(int i) => $"dot(v,{Vec(matrix[i..(i+4)])})+({F(matrix[i+4])})";
            return $$"""
                float4 c=src.eval(p);
                float4 v=float4(c.rgb/max(c.a,0.000001),c.a);
                float alpha=clamp({{Row(15)}},0.0,1.0);
                float3 rgb=float3({{Row(0)}},{{Row(5)}},{{Row(10)}});
                return half4(clamp(rgb*alpha,0.0,65504.0),alpha);
                """;
        }

        // 线性空间的 N²×N 色表，R/G 由双线性硬件采样，B 在相邻切片间插值。
        private static string Lut(string size) => $$"""
            float4 c=src.eval(p);
            float3 v=clamp(c.rgb/max(c.a,0.000001),0.0,1.0)*({{size}}-1.0);
            float2 uv=v.xy+float2(0.5);
            float3 low=aux.eval(uv+float2(floor(v.z)*{{size}},0)).rgb;
            float3 high=aux.eval(uv+float2(ceil(v.z)*{{size}},0)).rgb;
            return half4(mix(low,high,fract(v.z))*c.a,c.a);
            """;
    }
}
