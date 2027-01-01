public class WarmDoubleMethods
{
    private static double Polynomial(double x) => (1.5 * x - 0.25) * x + 3.75;
    private static double Ratio(double x, double y) => x / y;
    private static double Remainder(double x, double y) => x % y;
    private static double Negate(double x) => -x;
    private static double Clamp(double x) => x < -1.5 ? -1.5 : x > 2.5 ? 2.5 : x;
    private static bool Inside(double x) => x >= -1.5 && x <= 2.5;
    private static bool Outside(double x) => x < -1.5 || x > 2.5;
    private static bool Equal(double x, double y) => x == y;
    private static bool Distinct(double x, double y) => x != y;

    private static double Sum(double x, double end)
    {
        double result = 0.0;
        while (x < end)
        {
            result += x * x;
            x += 0.5;
        }
        return result;
    }

    private static double Product(double x)
    {
        double result = 1.0;
        for (double i = 1.0; i <= 4.0; i++) result *= x + i;
        return result;
    }

    // Alternate inputs before checking special values on the same methods.
    private static void Warm()
    {
        for (int i = 0; i < 48; i++)
        {
            double x = i * 0.25 - 4.0;
            Polynomial(x);
            Ratio(x, 2.0);
            Remainder(x, 3.0);
            Negate(x);
            Clamp(x);
            Inside(x);
            Outside(x);
            Equal(x, 1.0);
            Distinct(x, 1.0);
            Sum(x, 0.5);
            Product(x);
        }
    }

    public double Arithmetic()
    {
        double total = 0.0;
        for (int i = 0; i < 64; i++) total += Polynomial(i * 0.25 - 4.0);
        return total;
    }

    public string RemainderSigns()
    {
        Warm();
        return $"{Remainder(-7.5, 2.0)}/{Remainder(7.5, -2.0)}/{Remainder(-4.0, 2.0)}";
    }

    public string ZeroDivision()
    {
        Warm();
        return $"{Ratio(1.0, 0.0)}/{Ratio(1.0, -0.0)}/{Ratio(0.0, 0.0)}";
    }

    public string SignedZero()
    {
        Warm();
        return $"{Negate(0.0)}/{Negate(-0.0)}/{Ratio(-1.0, double.PositiveInfinity)}";
    }

    public string Conditional()
    {
        Warm();
        return $"{Clamp(double.NaN)}/{Clamp(double.PositiveInfinity)}/{Clamp(double.NegativeInfinity)}/{Clamp(-0.0)}";
    }

    public string Conditions()
    {
        Warm();
        return $"{Inside(double.NaN)}/{Outside(double.NaN)}/{Inside(-1.5)}/{Outside(double.NegativeInfinity)}";
    }

    public string Equality()
    {
        Warm();
        return $"{Equal(double.NaN, double.NaN)}/{Distinct(double.NaN, double.NaN)}/{Equal(0.0, -0.0)}";
    }

    public string Loops()
    {
        Warm();
        return $"{Sum(-1.5, 2.5)}/{Sum(double.NaN, 1.0)}/{Product(-0.5)}/{Product(1.5)}";
    }
}
