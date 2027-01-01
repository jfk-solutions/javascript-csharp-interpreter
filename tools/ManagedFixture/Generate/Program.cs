// Regenerate: dotnet run --project tools/ManagedFixture/Generate -c Release
// Verify only: dotnet run --project tools/ManagedFixture/Generate -c Release -- --check
using System.Runtime.CompilerServices;
using Samples;

#if DEBUG
throw new InvalidOperationException("Run the generator with -c Release.");
#else
static void Verify<T>(T actual, T expected, [CallerArgumentExpression(nameof(actual))] string? expression = null)
{
    if (!EqualityComparer<T>.Default.Equals(actual, expected))
        throw new InvalidOperationException($"{expression} returned {actual}, expected {expected}");
}

static string FixturePath([CallerFilePath] string source = "") =>
    Path.GetFullPath("../../../test/fixtures/managed.b64", Path.GetDirectoryName(source)!);

if (args is not ([] or ["--check"])) throw new ArgumentException("Expected no arguments or --check.");
Verify(Calculator.Add(13, -5), 8);
Verify(Calculator.Add(int.MaxValue, 1), int.MinValue);
Verify(Calculator.Sum(0), 0);
Verify(Calculator.Sum(10), 55);
Verify(Calculator.Twice(-12), -24);
Verify(Calculator.Root(6.25), 2.5);
Verify(Calculator.Label(true), "yes");
Verify(Calculator.Label(false), "no");
Verify(Calculator.Wide(9_007_199_254_740_993L), 9_007_204_254_740_993L);
Verify(Calculator.Half(uint.MaxValue), 2_147_483_647U);
Verify(Calculator.Recursive(7), 7);
Verify(Calculator.Identity(-42), -42);
Verify(Calculator.Identity(long.MinValue), long.MinValue);
Verify(Calculator.ArrayLength([1, 2, 3]), 3);
// Spin is solely for the interpreter's execution budget test.

var bytes = File.ReadAllBytes(typeof(Calculator).Assembly.Location);
var path = FixturePath();
if (args.Length == 0)
{
    Directory.CreateDirectory(Path.GetDirectoryName(path)!);
    File.WriteAllText(path, Convert.ToBase64String(bytes) + "\n");
}
else if (!bytes.AsSpan().SequenceEqual(Convert.FromBase64String(File.ReadAllText(path))))
    throw new InvalidOperationException("Regenerate the managed fixture.");
Console.WriteLine($"Verified .NET behavior and {bytes.Length} bytes of ManagedFixture.dll");
#endif
