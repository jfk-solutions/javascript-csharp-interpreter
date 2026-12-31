import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, after } from 'node:test';
import { CSharpInterpreter, parse } from '../src/index.js';

// dotnet run --project tools/RuntimeParity verifies this snapshot.
// Add -- --update to regenerate it after changing the shared C# cases.
const read = file => readFileSync(new URL('./parity/' + file, import.meta.url), 'utf8');
const expected = JSON.parse(read('expected.json'));

for (const fixture of ['IntegerArithmetic', 'IntegerConversions', 'IntegerLiterals', 'IntegerSources']) {
  describe('.NET 11 parity for ' + fixture, async () => {
    const source = read(fixture + '.cs');
    const methods = parse(source).classes[0].methods.filter(m => m.modifiers.includes('public'));
    const script = await new CSharpInterpreter().createAsync(source, fixture);
    after(() => script.dispose());

    it('covers every public method', () => {
      assert.deepEqual(methods.map(m => m.name).sort(), Object.keys(expected[fixture]).sort());
    });

    for (const [name, reference] of Object.entries(expected[fixture])) {
      it(name, () => {
        if (reference.startsWith('throws ')) {
          assert.throws(() => script.invoke(name), error => error.value?.Name === reference.slice(7), reference);
        } else {
          const value = script.invoke(name);
          if (/^-?\d+(?:\.\d+)?$/.test(reference)) {
            assert.ok(typeof value === 'number' || typeof value === 'bigint',
              'Expected a numeric result, received ' + typeof value);
            // JSON numbers would round values whose low bits distinguish cases.
            assert.equal(String(value), reference);
          } else {
            assert.equal(value, reference);
          }
        }
      });
    }
  });
}
