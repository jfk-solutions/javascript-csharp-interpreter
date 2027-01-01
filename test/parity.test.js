import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, after } from 'node:test';
import { CSharpInterpreter, parse } from '../src/index.js';
import { isDecimal } from '../src/decimal.js';

// dotnet run --project tools/RuntimeParity verifies this snapshot.
// Add -- --update to regenerate it after changing the shared C# cases.
const read = file => readFileSync(new URL('./parity/' + file, import.meta.url), 'utf8');
const expected = JSON.parse(read('expected.json'));

const fixtures = [
  'SeededRandom', 'WarmDoubleMethods',
  'LinqClosures',
  'IntegerAggregates',
  'IntegerBranches',
  'ConditionalResults', 'BoxedDefaults', 'NullCallbacks',
  'VirtualMarshal',
  'EmittedMethods',
  'BufferOperations',
  'ConditionalValues', 'ProjectionTerminals',
  'UnionCases',
  'IntegerArithmetic', 'IntegerConversions', 'IntegerLiterals', 'IntegerSources',
  'DecimalArithmetic', 'DecimalConversions', 'DecimalFormatting',
  'UserConversions', 'GenericConstraints', 'StructValues', 'ExtensionMembers', 'ConditionalOperators',
  'NullableOperators', 'QueryExpressions', 'Tuples', 'References', 'Deconstruction', 'Dispatch', 'Patterns',
  'Boxing', 'HotLoops', 'OverloadSelection', 'IndexersAndKeys', 'NaturalLambdas', 'LambdaInference',
  'EmptyQueries', 'DtoQueries', 'NamespaceLookup', 'CallerInfo', 'NetworkValues', 'ManagedSizes', 'TreeConstruction', 'TreeCalls', 'TreeVisitors', 'TreeBlocks', 'TreeFactories', 'TreeOperators', 'ExpressionTrees', 'SpanRanges', 'DelegateDefaults', 'GenericCollections', 'SpanOverloads', 'TargetArguments', 'ConditionalCalls', 'InterpolationHandlers', 'CollectionBuilders', 'InlineArrays', 'ModuleAndCollections', 'PriorityCases', 'ConversionChains'
];
for (const fixture of fixtures) {
  describe('.NET 11 parity for ' + fixture, async () => {
    const text = read(fixture + '.cs');
    const source = fixture === 'CallerInfo' ? [{path:'/virtual/test/parity/CallerInfo.cs',source:text}] : text;
    const methods = parse(source).classes[0].methods.filter(m => m.modifiers.includes('public'));
    const script = await new CSharpInterpreter().createAsync(source, fixture);
    after(() => script.dispose());

    it('covers every public method', () => {
      assert.deepEqual(methods.map(m => m.name).sort(), Object.keys(expected[fixture]).sort());
    });

    for (const {name,result} of methods) {
      const reference = expected[fixture][name];
      it(name, () => {
        if (typeof reference === 'string' && reference.startsWith('throws ')) {
          assert.throws(() => script.invoke(name), error => error.value?.Name === reference.slice(7), reference);
          return;
        }
        const value = script.invoke(name);
        if (result === 'decimal') {
          assert.ok(isDecimal(value), 'Expected an exact decimal');
          assert.equal(value.toString(), reference);
        } else if (result === 'int[]') {
          assert.deepEqual(value, reference);
        } else if (result === 'bool') {
          assert.equal(value, reference === 'True');
        } else if (result === 'string') {
          assert.equal(value, reference);
        } else {
          assert.ok(typeof value === 'number' || typeof value === 'bigint',
            'Expected a numeric result, received ' + typeof value);
          // JSON numbers would round values whose low bits distinguish cases.
          assert.equal(String(value), reference);
        }
      });
    }
  });
}
