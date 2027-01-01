import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

async function run(body) {
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Sample {
      string Kind(char c) => "char";
      string Kind(string s) => "string";
      public string Run() { ${body} }
    }`, 'Sample');
  try { return script.invoke('Run'); }
  finally { script.dispose(); }
}

test('string extrema skip null references and return null for empty and all-null sources',async ()=>{
  assert.equal(await run(`
    var words = new string[] {"b", null, "a"};
    var empty = Array.Empty<string>();
    var blank = new string[3];
    return $"{words.Min()}/{Enumerable.Max(words)}/{empty.Min()==null}/{empty.Max()==null}/{blank.Min()==null}/{blank.Max()==null}/{blank.Min(s=>s)==null}";
  `),'a/b/True/True/True/True/True');
});

test('Min and Max preserve char and string overloads, including projected values',async ()=>{
  assert.equal(await run(`
    var chars = new char[] {'b','c','a'};
    var strings = new string[] {"b","a"};
    var max = new[]{1,2}.Max(i=>i.ToString());
    return $"{chars.Min()}/{chars.Max()}/{Kind(chars.Min())}/{Kind(strings.Max())}/{max}/{"cab".Min()}";
  `),'a/c/char/string/2/a');
});

test('empty char extrema throw but nullable char extrema return null',async ()=>{
  assert.equal(await run(`
    var empty = Array.Empty<char>();
    var values = new char?[] { null, 'q', null, 'r' };
    string caught = "";
    try { empty.Max(); } catch (InvalidOperationException) { caught += "M"; }
    try { empty.Min(); } catch (InvalidOperationException) { caught += "m"; }
    return $"{caught}/{values.Min()}/{values.Max()}/{Array.Empty<char?>().Max()==null}";
  `),'Mm/q/r/True');
});

test('string extrema respect an explicit comparer and retain the first equal item',async ()=>{
  assert.equal(await run(`
    var words = new string[] { "B", null, "a", "A", "b" };
    var cmp = StringComparer.OrdinalIgnoreCase;
    return $"{words.Min(cmp)}/{words.Max(cmp)}/{words.Min(StringComparer.Ordinal)}";
  `),'a/B/A');
});
