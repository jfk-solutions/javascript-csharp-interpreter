import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const interpreter = new CSharpInterpreter({diagnostics:true});

test('locations are opt-in for both syntax trees and runtime errors', () => {
  const source = 'class C {\r\n  int F() => Missing;\r\n}';
  const basic = new CSharpInterpreter();
  assert.ok(!JSON.stringify(basic.parse(source)).includes('"location"'));
  assert.throws(() => basic.create(source).invoke('F'), error => !('location' in error));
  const expected = {sourcePath:null,className:'C',methodName:'F',line:2,column:14};
  assert.deepEqual(interpreter.parse(source).classes[0].methods[0].body.expr.location,expected);
  assert.throws(() => interpreter.create(source).invoke('F'), {location:expected});
});

test('a nested call into another partial declaration reports the throwing statement', () => {
  const script = interpreter.create([
    {path:'entry.cs',source:'namespace Lib; partial class C { void Run() => Fail(); }'},
    {path:'other.cs',source:'namespace Lib;\npartial class C {\n void Fail() {\n   throw new Exception("failure");\n }\n}'}
  ]);
  assert.throws(() => script.invoke('Run'), {
    message:'failure',
    location:{sourcePath:'other.cs',className:'Lib.C',methodName:'Fail',line:4,column:4}
  });
});

test('nested types, local functions and interpolation preserve original UTF-16 columns', () => {
  const source = 'class Outer { class Inner { string Run() {\u2028  string Local() => $"😀{Missing}";\n return Local(); } } }';
  const script = interpreter.create(source,'Outer.Inner');
  assert.throws(() => script.invoke('Run'), {
    location:{sourcePath:null,className:'Outer.Inner',methodName:'Local',line:2,column:26}
  });
});

test('awaited failures preserve the inner async location', async () => {
  const script = await interpreter.createAsync(
    'using System.Threading.Tasks;\nclass C {\n async Task Run() { await Fail(); }\n' +
    ' async Task Fail() {\n  await Task.Yield();\n  throw new Exception("async");\n }\n}');
  await assert.rejects(script.invoke('Run'), {
    message:'async',
    location:{sourcePath:null,className:'C',methodName:'Fail',line:6,column:3}
  });
});

test('diagnostic handling never invokes host getters and preserves frozen errors', () => {
  let reads = 0;
  const value = Object.freeze({get location() { reads++; }, get message() { reads++; }});
  for (const thrown of [value,Object.freeze(new Error('frozen'))]) {
    const script = new CSharpInterpreter({diagnostics:true,globals:{Fail() { throw thrown; }}})
      .create('class C { void Run() => Fail(); }');
    assert.throws(() => script.invoke('Run'),error => error === thrown);
  }
  assert.equal(reads,0);
});
