import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const interpreter = new CSharpInterpreter({diagnostics:true});

const callerHelper = 'using System.Runtime.CompilerServices; partial class App { ' +
  'string Site([CallerFilePath] string file="", [CallerLineNumber] int line=0) => file + ":" + line; }';

test('caller attributes use mapped lines and opaque file names until #line default',t=>{
  const source = [
    'partial class App { string Run() {',
    '  string result = Site();',
    '#line 40 "virtual://generated/part.cs" // keep slashes',
    '  result += "|" + Site();',
    '#line hidden',
    '  result += "|" + Site();',
    '#line 80',
    '  result += "|" + Site();',
    '#line 90 ""',
    '  result += "|" + Site();',
    '#line default',
    '  return result + "|" + Site();',
    '} }'
  ].join('\r\n');
  const app = new CSharpInterpreter().create([
    {path:'helper.cs',source:callerHelper},{path:'original.cs',source}
  ]);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'original.cs:2|virtual://generated/part.cs:40|' +
    'virtual://generated/part.cs:42|virtual://generated/part.cs:80|:90|original.cs:12');
});

test('inactive directives, comments and multiline string content cannot remap callers',t=>{
  const source = [
    'partial class App { string Run() {',
    '#if MAPPED',
    '#line 21 "active.cs"',
    '#else',
    '#line 500 "inactive.cs"',
    '#endif',
    '  string ignored = @"first',
    '#line 900',
    'last";',
    '  /*',
    '#line 901',
    '  */',
    '  return $"{Site()}";',
    '} }'
  ].join('\n');
  const app = new CSharpInterpreter({symbols:['MAPPED']}).create([
    {path:'helper.cs',source:callerHelper},{path:'sample.cs',source}
  ]);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'active.cs:30');
});

test('caller mapping stays local to the source file and leaves diagnostics physical',t=>{
  const app = interpreter.create([
    {path:'helper.cs',source:callerHelper},
    {path:'one.cs',source:'partial class App {\n#line 52 "generated.cs"\n string A() => Site();\n int Fail() => Missing;\n}'},
    {path:'two.cs',source:'partial class App {\n string B() => Site();\n}'}
  ]);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('A'),'generated.cs:52');
  assert.equal(app.invoke('B'),'two.cs:2');
  assert.throws(()=>app.invoke('Fail'),{
    location:{sourcePath:'one.cs',className:'App',methodName:'Fail',line:4,column:16}
  });
});

test('an enhanced line span ends at the next numeric mapping without leaking its file',t=>{
  const source = [
    'partial class App { string Run() {',
    '#line (123,2) - (124,5) "span.cs"',
    '  string result = Site();',
    '  result += "|" + Site();',
    '#line 77',
    '  result += "|" + Site();',
    '#line 2147483647 "ignored.cs"',
    '  return result + "|" + Site();',
    '} }'
  ].join('\n');
  const app = new CSharpInterpreter().create([
    {path:'helper.cs',source:callerHelper},{path:'app.cs',source}
  ]);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'span.cs:123|span.cs:124|app.cs:77|app.cs:79');
});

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
