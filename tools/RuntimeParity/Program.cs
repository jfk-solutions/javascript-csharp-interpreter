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
object[] fixtures = [
    new SeededRandom(), new WarmDoubleMethods(),
    new LinqClosures(),
    new IntegerAggregates(),
    new IntegerBranches(),
    new ConditionalResults(), new BoxedDefaults(), new NullCallbacks(),
    new VirtualMarshal(),
    new EmittedMethods(),
    new BufferOperations(),
    new ConditionalValues(), new ProjectionTerminals(),
    new UnionCases(),
    new IntegerArithmetic(), new IntegerConversions(), new IntegerLiterals(), new IntegerSources(),
    new DecimalArithmetic(), new DecimalConversions(), new DecimalFormatting(), new UserConversions(),
    new GenericConstraints(), new StructValues(), new ExtensionMembers(), new ConditionalOperators(),
    new NullableOperators(), new QueryExpressions(), new Tuples(), new References(), new Deconstruction(),
    new Dispatch(), new Patterns(), new Boxing(), new HotLoops(), new OverloadSelection(), new IndexersAndKeys(),
    new NaturalLambdas(), new LambdaInference(), new EmptyQueries(), new DtoQueries(),
    new ParityLookup.Scope.NamespaceLookup(), new CallerInfo(), new NetworkValues(), new ManagedSizes(), new TreeConstruction(), new TreeCalls(), new TreeVisitors(), new TreeBlocks(), new TreeFactories(), new TreeOperators(), new ExpressionTrees(), new SpanRanges(), new DelegateDefaults(), new GenericCollections(), new SpanOverloads(), new TargetArguments(), new ConditionalCalls(), new InterpolationHandlers(), new CollectionBuilders(), new InlineArrays(), new ModuleAndCollections(), new PriorityCases(), new ConversionChains()
];
foreach (object fixture in fixtures)
{
    var type = fixture.GetType();
    var methods = new JsonObject();
    foreach (var method in type.GetMethods(flags).OrderBy(m => m.Name, StringComparer.Ordinal))
    {
        try
        {
            // Text preserves all integer digits and the scale of decimals.
            var value = method.Invoke(fixture, null);
            if (value is int[] bits)
                methods.Add(method.Name, JsonSerializer.SerializeToNode(bits));
            else
                methods.Add(method.Name, Convert.ToString(value, CultureInfo.InvariantCulture));
        }
        catch (TargetInvocationException e) when (e.InnerException is OverflowException or DivideByZeroException
            or InvalidCastException or NullReferenceException or ArgumentNullException)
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
