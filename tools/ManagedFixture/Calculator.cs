namespace Samples;

public static class Calculator
{
    public static int Add(int a, int b) => a + b;

    public static int Sum(int n)
    {
        int total = 0;
        for (int i = 1; i <= n; i++) total += i;
        return total;
    }

    public static int Twice(int value) => DoubleValue(value);
    private static int DoubleValue(int value) => value * 2;
    public static double Root(double value) => System.Math.Sqrt(value);
    public static string Label(bool value) => value ? "yes" : "no";
    public static long Wide(long value) => value + 5_000_000_000L;
    public static uint Half(uint value) => value >> 1;
    public static int Recursive(int n) => n <= 0 ? 0 : 1 + Recursive(n - 1);
    public static int Spin() { while (true) { } }
    public static int Identity(int value) => value;
    public static long Identity(long value) => value;
    public static int ArrayLength(int[] input) => input.Length;
}
