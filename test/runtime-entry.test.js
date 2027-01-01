import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter as Runtime,parse} from '@jfk-solutions/javascript-csharp-interpreter/runtime';
import {CSharpInterpreter} from '@jfk-solutions/javascript-csharp-interpreter';

test('execution entry keeps multi-file execution and omits only project analysis',async()=>{
  const files = [
    {path:'Work.cs',source:'partial class Work { public int Run() => Value(); }'},
    {path:'Value.cs',source:'partial class Work { int Value() => 42; }'}
  ];
  assert.equal(parse(files).classes.length,1);
  const runtime = new Runtime();
  assert.equal(runtime.analyzeProject,undefined);
  assert.equal(typeof new CSharpInterpreter().analyzeProject,'function');
  for (const instance of [runtime.create(files,'Work'),await runtime.createAsync(files,'Work')]) {
    try { assert.equal(instance.invoke('Run'),42); }
    finally { instance.dispose(); }
  }
});
