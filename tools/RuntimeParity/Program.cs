using System.Globalization;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;

if (args is not ([] or ["--update"]))
{
    Console.Error.WriteLine("Usage: dotnet run --project tools/RuntimeParity [-- --update]");
    return 2;
}

CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
var output = new JsonObject();
const BindingFlags flags = BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly;
foreach (object fixture in new object[] { new IntegerArithmetic(), new IntegerConversions(), new IntegerLiterals(), new IntegerSources() })
{
    var type = fixture.GetType();
    var methods = new JsonObject();
    foreach (var method in type.GetMethods(flags).OrderBy(m => m.Name, StringComparer.Ordinal))
    {
        try
        {
            // Text preserves all digits of Int64 and UInt64 across JSON.parse.
            var value = method.Invoke(fixture, null);
            methods.Add(method.Name, Convert.ToString(value, CultureInfo.InvariantCulture));
        }
        catch (TargetInvocationException e) when (e.InnerException is OverflowException or DivideByZeroException)
        {
            methods.Add(method.Name, "throws " + e.InnerException.GetType().Name);
        }
    }
    output.Add(type.Name, methods);
}

var path = Path.Combine("test", "parity", "expected.json");
var json = output.ToJsonString(new JsonSerializerOptions { WriteIndented = true });
if (args.Length != 0)
{
    File.WriteAllText(path, json.ReplaceLineEndings("\n") + "\n");
    Console.WriteLine($"Updated {path}.");
}
else if (!JsonNode.DeepEquals(JsonNode.Parse(File.ReadAllText(path)), output))
{
    Console.Error.WriteLine($"The committed {path} differs from .NET {Environment.Version}:");
    Console.Error.WriteLine(json);
    return 1;
}
Console.WriteLine($"Verified {output.Sum(item => item.Value!.AsObject().Count)} cases using .NET {Environment.Version}.");
return 0;
