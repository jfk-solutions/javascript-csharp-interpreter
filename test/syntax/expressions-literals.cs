namespace Syntax.Expressions;

public static class Literals
{
    public static string Render(int count)
    {
        bool valid = true;
        object absent = null;
        char newline = '\n';
        var hex = 0xff_FFu;
        var binary = 0b1101_0110UL;
        var wide = 3_000_000_000L;
        var fraction = .25f;
        var scientific = 1.5e-2D;
        var price = 21.95m;
        var ordinary = "quoted \"text\" \u03b1";
        var verbatim = @"folder\file ""copy""";
        var raw = """a "quoted" word""";
        var utf8 = "sample"u8;
        var rawBytes = """line\n"""u8;
        var padded = $"{count,6:D3} {{ok}}";
        var path = $@"root\{count}";
        var alt = @$"{count}\leaf";
        var nested = $"{(valid ? $"{count}" : "none")}";
        var payload = $$"""
            { "value": {{count}}, "unit": "samples" }
            """;
        return padded + newline + path + alt + nested + payload;
    }
}
