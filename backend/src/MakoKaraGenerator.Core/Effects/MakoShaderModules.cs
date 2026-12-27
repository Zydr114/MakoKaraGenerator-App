namespace MakoKaraGenerator.Core.Effects;

// 模块是版本固定、无外部依赖的叶节点。展开器只识别这些键，不访问文件系统。
internal static class MakoShaderModules
{
    internal const string Version = "shader.stdlib.v1";
    internal static string? Source(string module) => module switch
    {
        "math" => """
            float saturate01(float x) { return clamp(x, 0.0, 1.0); }
            float remap(float x, float a, float b, float c, float d) {
                return a == b ? c : mix(c, d, (x-a)/(b-a));
            }
            float2 rotate2D(float2 p, float angle) {
                float s = sin(angle), c = cos(angle);
                return float2(c*p.x-s*p.y, s*p.x+c*p.y);
            }
            """,
        "noise" => """
            float2 mkgHash2(float2 p) {
                float3 q = fract(p.xyx * float3(0.1031,0.1030,0.0973));
                q += dot(q, q.yzx + 33.33);
                return fract((q.xx+q.yz)*q.zy);
            }
            float noise(float2 p) {
                float2 i = floor(p), t = fract(p);
                t = t*t*(3.0-2.0*t);
                return mix(mix(mkgHash2(i).x, mkgHash2(i+float2(1,0)).x,t.x),
                           mix(mkgHash2(i+float2(0,1)).x, mkgHash2(i+float2(1,1)).x,t.x),t.y);
            }
            float fbm(float2 p) {
                float v = 0.0, weight = 0.5;
                for (int k = 0; k < 5; ++k) {
                    v += weight*noise(p);
                    p = float2(1.6*p.x-1.2*p.y,1.2*p.x+1.6*p.y)+float2(7.1,3.7);
                    weight *= 0.5;
                }
                return v;
            }
            float voronoi(float2 p) {
                float2 i = floor(p), t = fract(p);
                float d = 4.0;
                for (int y = -1; y <= 1; ++y) {
                    for (int x = -1; x <= 1; ++x) {
                        float2 o = float2(x,y);
                        float2 v = o+mkgHash2(i+o)-t;
                        d = min(d,dot(v,v));
                    }
                }
                return sqrt(d);
            }
            float2 curlNoise(float2 p) {
                float2 e = float2(0.01,0);
                return float2(noise(p+e.yx)-noise(p-e.yx),noise(p-e)-noise(p+e))*50.0;
            }
            """,
        "sdf" => """
            float sdCircle(float2 p, float r) { return length(p)-r; }
            float sdBox(float2 p, float2 size) {
                float2 d = abs(p)-size;
                return length(max(d,float2(0)))+min(max(d.x,d.y),0.0);
            }
            float sdSegment(float2 p, float2 a, float2 b) {
                float2 v = b-a;
                float t = clamp(dot(p-a,v)/max(dot(v,v),1e-12),0.0,1.0);
                return length(p-a-t*v);
            }
            float smoothUnion(float a, float b, float k) {
                if (k <= 0.0) { return min(a,b); }
                float t = clamp(0.5+0.5*(b-a)/k,0.0,1.0);
                return mix(b,a,t)-k*t*(1.0-t);
            }
            """,
        "color" => """
            float3 rgbToOklch(float3 rgb) {
                float3 lms = float3(dot(rgb,float3(0.41222147,0.53633254,0.05144599)),
                                    dot(rgb,float3(0.21190350,0.68069955,0.10739696)),
                                    dot(rgb,float3(0.08830246,0.28171884,0.62997870)));
                float3 q = sign(lms)*pow(abs(lms),float3(1.0/3.0));
                float2 ab = float2(dot(q,float3(1.9779985,-2.4285922,0.4505937)),
                                  dot(q,float3(0.0259040,0.7827718,-0.8086758)));
                float c = length(ab);
                return float3(dot(q,float3(0.2104543,0.7936178,-0.0040720)),c,c<1e-6 ? 0.0 : atan(ab.y,ab.x));
            }
            float3 oklchToRgb(float3 lch) {
                float2 ab = lch.y*float2(cos(lch.z),sin(lch.z));
                float3 q = lch.x+float3(dot(ab,float2(0.3963378,0.2158038)),
                                       dot(ab,float2(-0.1055613,-0.0638542)),
                                       dot(ab,float2(-0.0894842,-1.2914855)));
                q = q*q*q;
                return float3(dot(q,float3(4.0767417,-3.3077116,0.2309699)),
                              dot(q,float3(-1.2684380,2.6097574,-0.3413194)),
                              dot(q,float3(-0.0041961,-0.7034186,1.7076147)));
            }
            float4 colorRamp(float4 a, float4 b, float t) { return mix(a,b,clamp(t,0.0,1.0)); }
            float4 coverageToColor(float coverage, float4 rgba) {
                float a = rgba.a*clamp(coverage,0.0,1.0);
                return float4(rgba.rgb*a,a);
            }
            float4 coverageToColor(float coverage) { return float4(clamp(coverage,0.0,1.0)); }
            """,
        "lighting" => """
            float3 normalFromHeight(float2 gradient, float strength) {
                return normalize(float3(-gradient*strength,1.0));
            }
            float fresnel(float3 normal, float3 viewDir, float f0) {
                return f0+(1.0-f0)*pow(1.0-clamp(dot(normal,viewDir),0.0,1.0),5.0);
            }
            float2 matcap(float3 normal) { return normal.xy*float2(0.5,-0.5)+0.5; }
            """,
        "easing" => """
            float easeInQuad(float t) { return t*t; }
            float easeOutCubic(float t) { float q = 1.0-t; return 1.0-q*q*q; }
            float easeInOutExpo(float t) {
                if (t<=0.0 || t>=1.0) { return clamp(t,0.0,1.0); }
                return t<0.5 ? 0.5*exp2(20.0*t-10.0) : 1.0-0.5*exp2(10.0-20.0*t);
            }
            """,
        "uv" => """
            float2 toUV(float2 p, float4 bounds) {
                return (p-bounds.xy)/max(bounds.zw-bounds.xy,float2(1e-6));
            }
            float2 fromUV(float2 uv, float4 bounds) { return mix(bounds.xy,bounds.zw,uv); }
            float2 mirrorUV(float2 uv) { return 1.0-abs(2.0*fract(uv*0.5)-1.0); }
            """,
        _ => null,
    };
}
