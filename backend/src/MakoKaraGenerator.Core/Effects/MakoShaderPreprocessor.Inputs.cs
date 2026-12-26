using System.Globalization;
using System.Text;

namespace MakoKaraGenerator.Core.Effects;

public static partial class MakoShaderPreprocessor
{
    private sealed class AutomaticInputs
    {
        internal HashSet<string> Fields { get; } = new(StringComparer.Ordinal);
        internal Dictionary<string, ShaderUniformDeclaration> Uniforms { get; } = new(StringComparer.Ordinal);
        internal Dictionary<string, ShaderChildDeclaration> Children { get; } = new(StringComparer.Ordinal);
        internal Dictionary<string, GraphInputSource> Coverage { get; } = new(StringComparer.Ordinal);
        private readonly Dictionary<string, string> _samplers = new(StringComparer.Ordinal);
        internal bool NeedsPosition { get; private set; }
        internal bool NeedsLocal { get; private set; }

        internal static bool LocalField(string name)
            => name is "localUV" or "glyphUV" or "lineUV" or "lineLocal" or "tokenLocal" or "glyphLocal" or "originalPosition";

        internal string? Use(string field)
        {
            Fields.Add(field);
            if (field == "glyphLocal") Children.TryAdd("mkgGlyphMap", new("mkgGlyphMap", ShaderSurfaceKind.Coverage));
            if (LocalField(field) || field is "sweepAge" or "sweepDistance" or "sweepCoverage")
            {
                NeedsLocal = true;
                NeedsPosition = true;
                Add("Inverse", ShaderUniformKind.Matrix3x3);
                Add("Warp");
                Children.TryAdd("mkgLocalMap", new("mkgLocalMap", ShaderSurfaceKind.Coverage));
            }
            if (field is "screenUV" or "canvasPx" or "projectedPosition" or "glyphDistance" or "glyphGradient" or "glyphNormal")
                NeedsPosition = true;
            return field switch
            {
                "time" => Add("Time"),
                "screenUV" => "mkgCanvas/" + Add("CanvasSize", ShaderUniformKind.Float2),
                "canvasPx" or "projectedPosition" => "mkgCanvas",
                "originalPosition" => "mkgOriginal()",
                "localUV" => UV("Target"),
                "glyphUV" => "mkgGlyphUV(" + UV("Glyph") + ")",
                "lineUV" => UV("Line"),
                "lineLocal" => Local("Line"),
                "glyphLocal" => "mkgGlyphLocal(" + Local("Glyph") + ")",
                "tokenLocal" => Local("Token"),
                "targetSize" => Add("TargetSize", ShaderUniformKind.Float2),
                "inkBounds" => Add("InkBounds", ShaderUniformKind.Float4),
                "coverage" => Mask("Coverage", GraphInputSource.TargetRegionCoverage),
                "fillCoverage" => Mask("FillCoverage", GraphInputSource.GlyphCoverage),
                "strokeCoverage" => Mask("StrokeCoverage", GraphInputSource.StrokeCoverage),
                "glyphDistance" => Glyph("GlyphDistance", ShaderSurfaceKind.Distance, "mkgCanvas", "r"),
                "glyphGradient" => Glyph("GlyphGradient", ShaderSurfaceKind.Vector2, "mkgCanvas", "rg"),
                "glyphNormal" => Glyph("GlyphNormal", ShaderSurfaceKind.Normal, "mkgCanvas", "rgb"),
                "sweepDistance" => Distance(),
                "sweepCoverage" => Add("SweepStarted") + " * (" + Add("SweepProgress") + " >= 1.0 || " + Distance() + " <= 0.0 ? 1.0 : 0.0)",
                "sweepAge" => Age(),
                "fontSize" or "visualIndex" or "clusterCount" or "seed" or "revealProgress" or "exitProgress" or "singingProgress"
                    or "sweepProgress" or "sweepSpeed" or "sweepDirection" => Add(char.ToUpperInvariant(field[0]) + field[1..]),
                _ => null,
            };
        }

        private string Add(string name, ShaderUniformKind kind = ShaderUniformKind.Float, int? count = null)
        {
            string id = "mkg" + name;
            Uniforms.TryAdd(id, new(id, kind, count));
            return id;
        }

        internal string Sampler(string name)
        {
            Fields.Add(name);
            string function = "mkg" + name;
            if (_samplers.ContainsKey(name)) return function;
            Add("CaptureRect", ShaderUniformKind.Float4);
            var (type, expr) = name switch
            {
                "sampleCoverage" => ("float", Glyph("FillCoverage", ShaderSurfaceKind.Coverage, "p", "a")),
                "sampleGlyphDistance" => ("float", Glyph("GlyphDistance", ShaderSurfaceKind.Distance, "p", "r")),
                "sampleGlyphGradient" => ("float2", Glyph("GlyphGradient", ShaderSurfaceKind.Vector2, "p", "rg")),
                "sampleGlyphNormal" => ("float3", Glyph("GlyphNormal", ShaderSurfaceKind.Normal, "p", "rgb")),
                _ => throw new InvalidOperationException(),
            };
            _samplers.Add(name, $"{type} {function}(float2 uv) {{ float2 p=mkgCaptureRect.xy+uv*mkgCaptureRect.zw; return {expr}; }}");
            return function;
        }

        private string Glyph(string name, ShaderSurfaceKind kind, string pos, string channels)
        {
            string id = "mkg" + name;
            Coverage.TryAdd(id, GraphInputSource.GlyphCoverage);
            Children.TryAdd(id, new(id, kind));
            return id + ".eval(" + pos + ")." + channels;
        }

        private string Mask(string name, GraphInputSource source)
        {
            NeedsPosition = true;
            string id = "mkg" + name;
            Coverage.TryAdd(id, source);
            Children.TryAdd(id, new(id, ShaderSurfaceKind.Coverage));
            return id + ".eval(mkgCanvas).a";
        }

        private string Local(string name) => "(mkgOriginal()-" + Add(name + "Rect", ShaderUniformKind.Float4) + ".xy)";
        private string UV(string name) => Local(name) + "/mkg" + name + "Rect.zw";
        private string Distance() => "(mkgOriginal().x-" + Add("SweepPositionX") + ")*" + Add("SweepDirection");

        private string Age()
        {
            Add("SweepSegments", ShaderUniformKind.Float4, MaximumSweepSegments);
            Add("SweepCount", ShaderUniformKind.Int);
            return "mkgAge(mkgOriginal().x)";
        }

        internal string Preamble()
        {
            var code = new StringBuilder();
            foreach (var declaration in Uniforms.Values)
            {
                string type = declaration.Kind switch
                {
                    ShaderUniformKind.Float => "float",
                    ShaderUniformKind.Float2 => "float2",
                    ShaderUniformKind.Float4 => "float4",
                    ShaderUniformKind.Int => "int",
                    ShaderUniformKind.Matrix3x3 => "float3x3",
                    _ => throw new InvalidOperationException(),
                };
                code.Append("uniform ").Append(type).Append(' ').Append(declaration.Name);
                if (declaration.ArrayLength is int count) code.Append('[').Append(count.ToString(CultureInfo.InvariantCulture)).Append(']');
                code.Append(";\n");
            }
            foreach (var child in Children.Values) code.Append("uniform shader ").Append(child.Name).Append(";\n");
            foreach (var sampler in _samplers.Values) code.Append(sampler).Append('\n');
            if (NeedsPosition) code.Append("float2 mkgCanvas;\n");
            if (NeedsLocal)
                code.Append("""
                    float2 mkgOriginal() {
                        if (mkgWarp > 0.0) {
                            float4 local = mkgLocalMap.eval(mkgCanvas);
                            if (local.r != -65504.0) { return local.rg; }
                        }
                        return (mkgInverse * float3(mkgCanvas,1)).xy;
                    }
                    """).Append('\n');
            if (Fields.Contains("glyphUV"))
                code.Append("""
                    float2 mkgGlyphUV(float2 fallbackUV) {
                        if (mkgWarp > 0.0) {
                            float4 local = mkgLocalMap.eval(mkgCanvas);
                            if (local.r != -65504.0) { return local.ba; }
                        }
                        return fallbackUV;
                    }
                    """).Append('\n');
            if (Fields.Contains("glyphLocal"))
                code.Append("""
                    float2 mkgGlyphLocal(float2 fallbackPx) {
                        if (mkgWarp > 0.0) {
                            float4 local = mkgGlyphMap.eval(mkgCanvas);
                            if (local.r != -65504.0) { return local.ba; }
                        }
                        return fallbackPx;
                    }
                    """).Append('\n');
            if (Fields.Contains("sweepAge"))
                code.Append(FormattableString.Invariant($$"""
                    float mkgAge(float x) {
                        for (int i=0; i<{{MaximumSweepSegments}}; ++i) {
                            float4 segment = mkgSweepSegments[i];
                            if (i<mkgSweepCount && x>=min(segment.x,segment.y) && x<=max(segment.x,segment.y)) {
                                if (segment.x==segment.y) { return segment.z; }
                                return mix(segment.z,segment.w,(x-segment.x)/(segment.y-segment.x));
                            }
                        }
                        return 0.0;
                    }
                    """));
            return code.ToString();
        }
    }
}
