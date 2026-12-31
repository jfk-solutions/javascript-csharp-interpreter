using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using System.Text.Json;

// Only syntax trees are constructed. No references are bound and the inputs
// are never compiled, loaded as assemblies or executed.
var options = new CSharpParseOptions(LanguageVersion.CSharp15, DocumentationMode.Diagnose);
var syntaxAssembly = typeof(CSharpSyntaxNode).Assembly;
var concrete = syntaxAssembly.ExportedTypes
    .Where(t => !t.IsAbstract && typeof(CSharpSyntaxNode).IsAssignableFrom(t))
    .Where(t => !t.IsDefined(typeof(ObsoleteAttribute), false))
    .ToHashSet();
var seen = new HashSet<Type>();
var kinds = new HashSet<SyntaxKind>();
var failed = false;
// Exercise contextual names inside several unrelated productions. Keep these
// separate from the hand-authored fixture inventory and its node counts.
using var matrix = JsonDocument.Parse(File.ReadAllText("test/syntax/contextual.json"));
var root = matrix.RootElement;
int cases = 0;
foreach (var group in root.GetProperty("groups").EnumerateArray())
foreach (var context in group.GetProperty("contexts").EnumerateArray())
foreach (var word in root.GetProperty("words").GetString()!.Split(' '))
{
    var escape = group.GetProperty("escape").EnumerateArray().Any(e => e.GetString() == word);
    var code = context.GetString()!.Replace("$", escape ? "@" + word : word);
    var tree = CSharpSyntaxTree.ParseText(code, options);
    var error = tree.GetDiagnostics().FirstOrDefault(d => d.Severity == DiagnosticSeverity.Error);
    if (error is not null)
    {
        Console.Error.WriteLine($"{error} in {code}");
        failed = true;
    }
    cases++;
}
Console.WriteLine($"Checked {cases} contextual identifier cases.");
var files = Directory.EnumerateFiles("test/syntax")
    .Where(file => Path.GetExtension(file) is ".cs" or ".csx").Order().ToArray();
if (files.Length == 0) throw new InvalidOperationException("No syntax fixtures found");
foreach (var file in files)
{
    var mode = file.EndsWith(".csx") ? SourceCodeKind.Script : SourceCodeKind.Regular;
    var tree = CSharpSyntaxTree.ParseText(File.ReadAllText(file), options.WithKind(mode), file);
    var errors = tree.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error).ToArray();
    if (errors.Length != 0)
    {
        foreach (var error in errors) Console.Error.WriteLine(error);
        failed = true;
        continue;
    }
    foreach (var node in tree.GetRoot().DescendantNodesAndSelf(descendIntoTrivia: true))
    {
        seen.Add(node.GetType());
        kinds.Add(node.Kind());
    }
}
Console.WriteLine($"Roslyn {syntaxAssembly.GetName().Version}, C# 15, {files.Length} source files");
Console.WriteLine($"Roslyn fixture inventory (including structured trivia): {concrete.Intersect(seen).Count()}/{concrete.Count} concrete syntax node classes and {kinds.Count} node kinds.");
// Error recovery has its own fixture. Never include these nodes in the
// successful syntax total, or require the interpreter to accept invalid code.
var invalid = CSharpSyntaxTree.ParseText(File.ReadAllText("test/syntax/recovery.invalid"), options);
if (!invalid.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error))
    throw new InvalidOperationException("The recovery fixture must be invalid");
var recovery = invalid.GetRoot().DescendantNodesAndSelf(descendIntoTrivia: true).Select(n=>n.GetType()).ToHashSet();
var expectedRecovery = new HashSet<Type> { typeof(IncompleteMemberSyntax), typeof(BadDirectiveTriviaSyntax), typeof(SkippedTokensTriviaSyntax) };
foreach (var missing in concrete.Except(seen).OrderBy(t => t.Name))
{
    if (expectedRecovery.Contains(missing) && recovery.Contains(missing))
        Console.WriteLine("Error recovery only: " + missing.Name);
    else {
        Console.Error.WriteLine("Missing node: " + missing.Name);
        failed = true;
    }
}
if (args.Contains("--kinds"))
    foreach (var kind in Enum.GetValues<SyntaxKind>().Distinct().Except(kinds).Order())
        if ((int)kind >= (int)SyntaxKind.IdentifierName &&
            !kind.ToString().EndsWith("Token") && !kind.ToString().EndsWith("Keyword"))
            Console.WriteLine("Missing kind: " + kind);
return failed ? 1 : 0;
