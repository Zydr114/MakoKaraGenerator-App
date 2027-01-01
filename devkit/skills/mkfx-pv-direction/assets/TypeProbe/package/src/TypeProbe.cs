using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record SwitchState(bool Live) : PreparedEffect;
public sealed class TypeProbe : IPureKaraokeEffect<SwitchState>, ITokenTypographyEffect
{
    public void ConfigureTypography(TypographyContext source, TypographyOutput output)
    {
        if (source.Parameters.GetEnum("mode") == "normal") return;
        foreach (var token in source.Tokens)
            if (token.Text == "星")
                output.Set(token.Id, "Noto Serif CJK JP", 142f);
    }

    public SwitchState Declare(DeclareContext source) => new(source.Parameters.GetEnum("mode") == "live");

    public void Evaluate(in TextFrame frame, SwitchState state, TextOutput output)
    {
        if (!state.Live) return;
        var singing = frame.Text.Select().BaseOnly().WithInk().IndependentOnly()
            .WherePhase(TextSingingPhase.Current).InSourceOrder();
        foreach (var c in singing)
            if (frame.Content.GetToken(c.Target.TokenId).Text == "星" &&
                frame.GetTypography(c.Target) is { FontSizePx: 142f })
                output.SetFontFamily(c.Target, "Noto Sans CJK JP");
    }
}
