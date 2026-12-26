using System.Collections.Immutable;
using System.Globalization;
using System.Text.Json;
using static MakoKaraGenerator.Core.Effects.EffectPackageJson;
using Kind = MakoKaraGenerator.Core.Effects.ShaderSurfaceKind;

namespace MakoKaraGenerator.Core.Effects;

public static partial class EffectPackageImageGraphs
{
    // 固定内建操作在读包时降为普通图节点。依赖、类型、预算、预检和释放复用同一条执行路径。
    // 只向固定 SkSL 模板写入受限数字，绝不拼接包内标识符或表达式。
    private sealed partial class Builtins(ImmutableArray<ImageGraphNode>.Builder nodes,
        ImmutableDictionary<string, ShaderProgramDefinition>.Builder programs, bool enabled, bool glyphData = false)
    {
        internal ImmutableDictionary<string, ShaderProgramDefinition>.Builder Programs { get; } = programs;

        internal static string[]? Fields(string op) => op switch
        {
            "Bloom" => ["input", "threshold", "intensity", "radiusPx"],
            "ExtractBrightness" => ["input", "threshold"],
            "Emission" => ["input", "intensity"],
            "Downsample" or "Upsample" => ["input"],
            "DirectionalBlur" => ["input", "angleDeg", "radiusPx"],
            "RadialBlur" or "ZoomBlur" => ["input", "center", "radiusPx"],
            "ChromaticAberration" => ["input", "offsetPx"],
            "Vignette" => ["input", "center", "radiusPx", "strength"],
            "Displacement" or "VectorDisplacement" => ["input", "map", "scalePx"],
            "Dilate" or "Erode" => ["input", "radiusPx"],
            "ColorRamp" => ["input", "startColor", "endColor"],
            "ColorMatrix" => ["input", "matrix"],
            "LUT3D" => ["input", "lut", "size"],
            "DistanceField" => ["input", "maxDistancePx"],
            "Gradient" => ["input", "inputType"],
            "NormalFromHeight" => ["input", "inputType", "strength"],
            _ => null,
        };

        internal ImageGraphNode.RuntimeShader Read(JsonElement item, string path, string id, string op, GraphNodeBounds bounds)
        {
            if (!enabled) throw Error("PackageCapabilityMissing", path, "内建图操作需要 graph.nodes.v2。");
            GraphReference Ref(string key) => Reference(item.GetProperty(key), path + "." + key);
            double Scalar(string key, double min = 0, double max = 256, bool whole = false)
            {
                double value = Number(item.GetProperty(key), path + "." + key);
                if (value < min || value > max || whole && value != Math.Truncate(value))
                    throw Error("GraphBuiltinValueInvalid", path + "." + key, "内建图操作数值超出范围。");
                return value;
            }
            double[] Vector(string key, int size, double min, double max)
            {
                var values = Components(item.GetProperty(key), path + "." + key, size);
                if (values.Any(x => x < min || x > max)) throw Error("GraphBuiltinValueInvalid", path + "." + key, "内建图操作分量超出范围。");
                return values;
            }
            void Sample(double radius)
            {
                if (radius > bounds.MaximumSampleOffsetPx)
                    throw Error("GraphBuiltinBoundsInsufficient", path + ".bounds.maxSampleOffsetPx", "采样偏移超过声明。");
            }

            var input = Ref("input");
            ImageGraphNode.RuntimeShader Color(string body, double scale = 1) => Pass(id, bounds, input, Kind.Color, Kind.Color, body, scale);
            string Center() => Vec(Vector("center", 2, -65536, 65536));
            string Threshold() => F(Scalar("threshold", 0, 65504));
            string Intensity() => F(Scalar("intensity", 0, 64));
            switch (op)
            {
                case "Bloom":
                    double r = Scalar("radiusPx");
                    Sample(r);
                    return Color(Bloom(Threshold(), Intensity(), F(r / Math.Sqrt(2))));
                case "ExtractBrightness":
                    return Color("float4 c=src.eval(p); " + Brightness(Threshold()) + "return c;");
                case "Emission":
                    return Color($"float4 c=src.eval(p); return half4(min(c.rgb*{Intensity()},float3(65504)),c.a);");
                case "Downsample":
                    Sample(1);
                    return Color("""
                        float4 c=src.eval(p+float2(-0.5,-0.5))+float4(src.eval(p+float2(0.5,-0.5)));
                        c+=src.eval(p+float2(-0.5,0.5)); c+=src.eval(p+float2(0.5,0.5));
                        return c*0.25;
                        """, 0.5);
                case "Upsample": return Color("return src.eval(p);");
                case "DirectionalBlur":
                    double theta = Scalar("angleDeg", -360, 360) * (Math.PI / 180);
                    Sample(Scalar("radiusPx"));
                    return Color(Blur(Vec([Math.Cos(theta), Math.Sin(theta)]), F(Scalar("radiusPx"))));
                case "RadialBlur" or "ZoomBlur":
                    Sample(Scalar("radiusPx"));
                    if (op == "RadialBlur") return Color(Radial(Center(), F(Scalar("radiusPx"))));
                    return Color($"float2 v=p-{Center()}; " + Blur("v/max(length(v),1.0)", F(Scalar("radiusPx"))));
                case "ChromaticAberration":
                    var offset = Vector("offsetPx", 2, -256, 256);
                    Sample(Math.Sqrt(offset[0]*offset[0] + offset[1]*offset[1]));
                    return Color($$"""
                        float2 delta={{Vec(offset)}};
                        float4 a=src.eval(p+delta), b=src.eval(p), c=src.eval(p-delta);
                        return half4(a.r,b.g,c.b,max(a.a,max(b.a,c.a)));
                        """);
                case "Vignette":
                    return Color($$"""
                        float4 c=src.eval(p);
                        float v=smoothstep(0.0,{{F(Scalar("radiusPx",0.01,65536))}},distance(p,{{Center()}}));
                        return half4(c.rgb*(1.0-v*{{F(Scalar("strength",0,1))}}),c.a);
                        """);
                case "Displacement" or "VectorDisplacement":
                    double scale = Scalar("scalePx", -256, 256);
                    Sample(Math.Abs(scale));
                    var kind = op == "Displacement" ? Kind.Scalar : Kind.Vector2;
                    string vector = kind == Kind.Scalar ? "float2(aux.eval(p).r,0)" : "aux.eval(p).rg";
                    return Pass(id, bounds, input, Kind.Color, Kind.Color, $$"""
                        float2 v={{vector}};
                        return src.eval(p+v/max(1.0,length(v))*{{F(scale)}});
                        """, secondary: Ref("map"), secondaryKind: kind);
                case "Dilate" or "Erode":
                    int radius = (int)Scalar("radiusPx", 1, 16, true);
                    Sample(radius);
                    var horizontal = Intermediate();
                    nodes.Add(Pass(horizontal, bounds, input, Kind.Coverage, Kind.Coverage, Morphology(op, radius, "i,0")));
                    return Pass(id, FixedBounds(radius, bounds.Edge), GraphReference.Node(horizontal), Kind.Coverage,
                        Kind.Coverage, Morphology(op, radius, "0,i"));
                case "ColorRamp":
                    return Color($$"""
                        float4 c=src.eval(p);
                        float t=clamp(dot(c.rgb,float3(0.2126,0.7152,0.0722))/max(0.000001,c.a),0.0,1.0);
                        float4 ramp=mix({{Vec(Vector("startColor",4,0,1))}},{{Vec(Vector("endColor",4,0,1))}},t);
                        return half4(ramp.rgb*ramp.a,ramp.a)*c.a;
                        """);
                case "ColorMatrix":
                    return Color(ColorMatrix(Vector("matrix", 20, -64, 64)));
                case "LUT3D":
                    return Pass(id, bounds, input, Kind.Color, Kind.Color, Lut(F(Scalar("size", 2, 64, true))), secondary: Ref("lut"));
                case "DistanceField":
                    int max = (int)Scalar("maxDistancePx", 1, 64, true);
                    Sample(max);
                    return DistanceField(id, input, bounds, max);
                case "Gradient" or "NormalFromHeight":
                    var height = Surface(RequiredText(item, "inputType", path), path + ".inputType");
                    if (height is not (Kind.Distance or Kind.Scalar) && !(height == Kind.Vector2 && op == "NormalFromHeight"))
                        throw Error("GraphBuiltinValueInvalid", path + ".inputType", "高度须为 distance 或 scalar，法线也可读取 vector2 梯度。");
                    if (height != Kind.Vector2) Sample(1);
                    return Derivative(id, input, bounds, height, op == "Gradient" ? null : Scalar("strength", 0, 64));
                default: throw new InvalidOperationException();
            }
        }

        private string Intermediate() => "@mkg:" + nodes.Count.ToString(CultureInfo.InvariantCulture);
        private static GraphNodeBounds FixedBounds(double sample, GraphEdgeMode edge)
            => new(new GraphExpansion.Literal(0), 0, sample, edge);

        private ImageGraphNode.RuntimeShader Pass(string id, GraphNodeBounds bounds, GraphReference input, Kind sourceKind,
            Kind output, string body, double scale = 1, GraphReference? secondary = null, Kind secondaryKind = Kind.Color,
            bool useDensity = false)
        {
            string index = Programs.Count.ToString(CultureInfo.InvariantCulture);
            string programId = "@mkg:" + index; // ':' 不允许作为包内程序路径
            List<ShaderChildDeclaration> declarations = [new("src", sourceKind)];
            List<KeyValuePair<string, GraphReference>> children = [new("src", input)];
            string signature = "uniform shader src;\n";
            if (secondary is { } aux)
            {
                declarations.Add(new("aux", secondaryKind));
                children.Add(new("aux", aux));
                signature += "uniform shader aux;\n";
            }
            if (useDensity) signature += "uniform float2 mkgRasterDensity;\n";
            Programs.Add(programId, new("host/builtin-" + index + ".sksl", signature + "half4 main(float2 p) {\n" + body + "\n}",
                ShaderProgramDefinition.RasterProfile, [], declarations)
            {
                Expansion = useDensity ? new([], [], [new("mkgRasterDensity", ShaderUniformKind.Float2)], [],
                    ImmutableDictionary<string, GraphInputSource>.Empty, false) : null,
            });
            return new(id, programId, output, [], children, bounds) { ResolutionScale = scale, IsGlyphData = glyphData };
        }

        private static string F(double x)
        {
            string value = ((float)x).ToString("R", CultureInfo.InvariantCulture);
            return value.AsSpan().IndexOfAny('.', 'E') < 0 ? value + ".0" : value;
        }

        private static string Vec(double[] x) => "float" + x.Length.ToString(CultureInfo.InvariantCulture) + "(" + string.Join(',', x.Select(F)) + ")";
    }
}
