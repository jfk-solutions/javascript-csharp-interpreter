using System;

public class DecimalFormatting
{
    public decimal RoundEvenDown() => decimal.Round(12.345m, 2);
    public decimal RoundEvenUp() => decimal.Round(-12.355m, 2);
    public decimal RoundNoPadding() => decimal.Round(1.2m, 4);
    public decimal RoundAway() => decimal.Round(-2.50m, MidpointRounding.AwayFromZero);
    public decimal RoundZero() => decimal.Round(-1.999m, 1, MidpointRounding.ToZero);
    public decimal RoundFloor() => decimal.Round(-2.31m, 1, MidpointRounding.ToNegativeInfinity);
    public decimal RoundCeiling() => decimal.Round(2.31m, 1, MidpointRounding.ToPositiveInfinity);
    public decimal RoundPrecise() => Math.Round(123456789012345678901234.5678m, 3);
    public decimal ParsedScale() => decimal.Parse("-12345678901234567890.50000");
    public string ExactText() => 12345678901234567890.123456780m.ToString();
    public string NegativeZeroText() => (-0.000m).ToString();
    public string TinyText() => 1E-28m.ToString();
    public string FixedPadding() => 123.40m.ToString("F5");
    public string FixedMidpoint() => 1.245m.ToString("F2");
    public string Grouped() => (-12345678901234567890.3456m).ToString("N3");
    public string Percent() => decimal.MaxValue.ToString("P2");
    public string CustomPadding() => 5.1200m.ToString("000.0###");
    public string Scientific() => 0.000001234567890123456789m.ToString("E12");
    public string General() => 12345678901234567890.123456780m.ToString("G29");
    public string Interpolated() => $"value={0.1000m}, rounded={12.345m:F2}";
}
