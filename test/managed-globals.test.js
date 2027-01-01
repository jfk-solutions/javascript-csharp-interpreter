import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';
import {readFileSync} from 'node:fs';
import {loadAssembly,managedGlobals} from '../src/managed/index.js';

const sum = {type:'Samples.Calculator',name:'Add',parameters:['int','int'],as:'Sum'};

function calculator(t,options={}) {
  const image = readFileSync(new URL('./fixtures/managed.b64',import.meta.url),'utf8');
  const assembly = loadAssembly(Buffer.from(image,'base64'));
  t.after(()=>assembly.dispose());
  const globals = managedGlobals(assembly,[
    {...sum,as:'Plus'},
    {type:sum.type,name:'Sum',parameters:['int']},
    {type:sum.type,name:'Recursive',parameters:['int']}
  ]);
  const script = new CSharpInterpreter({globals,...options}).create(`
    class Script {
      int Run() => Calculator.Plus(19,23);
      int Original() => Calculator.Add(19,23);
      int Unbound() => Calculator.Twice(21);
      int Loop(int n) => Calculator.Sum(n);
      int Recurse(int n) => Calculator.Recursive(n);
    }`,'Script');
  t.after(()=>script.dispose());
  return {assembly,script,globals};
}

test('script calls only the selected methods of a loaded assembly until disposal',t=>{
  const {assembly,script} = calculator(t);
  assert.equal(script.invoke('Run'),42);
  for (const name of ['Original','Unbound']) assert.throws(()=>script.invoke(name),/Unavailable member/);
  assembly.dispose();
  assert.throws(()=>script.invoke('Run'),/Assembly disposed/);
  script.dispose();
  assert.throws(()=>script.invoke('Run'),/Instance disposed/);
});

test('managed loops and recursive calls consume the calling script’s execution budget',t=>{
  const {script,globals} = calculator(t,{maxSteps:300,maxDepth:8});
  const calc = globals.Calculator;
  assert.equal(script.invoke('Loop',2),calc.Sum(2));
  assert.equal(script.invoke('Recurse',2),calc.Recursive(2));
  // Both inputs fit the assembly's own limits when invoked directly.
  assert.doesNotThrow(()=>calc.Sum(500));
  assert.doesNotThrow(()=>calc.Recursive(12));
  assert.throws(()=>script.invoke('Loop',500),/^RangeError: Step limit exceeded$/);
  assert.throws(()=>script.invoke('Recurse',12),/^RangeError: Call depth limit exceeded$/);
  assert.equal(script.invoke('Run'),42);
});

test('managed globals expose only selected static methods under the chosen names',t=>{
  const calls = [];
  const assembly = {
    bind(type,name,parameters) {
      assert.equal(this,assembly);
      calls.push([type,name,parameters]);
      if (name==='Add') return (a,b)=>a+b;
      if (name==='Double') return value=>value*2;
      if (name==='Answer') return ()=>42;
      throw new Error('Unselected method');
    }
  };
  const globals = managedGlobals(assembly,[
    sum,{type:sum.type,name:'Double',parameters:['int']},{type:'Values',name:'Answer',parameters:[]}
  ]);
  assert.deepEqual(calls,[[sum.type,'Add',['int','int']],[sum.type,'Double',['int']],['Values','Answer',[]]]);
  assert.notEqual(calls[0][2],sum.parameters);
  assert.equal(Object.getPrototypeOf(globals),null);
  assert.equal(Object.getPrototypeOf(globals.Calculator),null);
  assert.deepEqual(Object.keys(globals),['Calculator','Values']);
  assert.deepEqual(Object.keys(globals.Calculator),['Sum','Double']);
  const app = new CSharpInterpreter({globals}).create(`
    class Script {
      int Run() => Calculator.Double(Calculator.Sum(Values.Answer(), 3));
      int Original() => Calculator.Add(1, 2);
      int Hidden() => Calculator.Secret();
      object Bind() => Calculator.bind;
    }`,'Script');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),90);
  for (const name of ['Original','Hidden','Bind']) assert.throws(()=>app.invoke(name),/Unavailable member/);
  assert.equal(calls.length,3);
});

test('managed globals reject ambiguous classes and duplicate destinations before binding',()=>{
  const assembly = {bind(){ assert.fail('Unexpected bind'); }};
  assert.throws(()=>managedGlobals(assembly,[sum,{...sum,type:'Other.Calculator',as:'Other'}]),/Conflicting/);
  assert.throws(()=>managedGlobals(assembly,[sum,sum]),/Duplicate/);
  assert.throws(()=>managedGlobals(assembly,[sum,{...sum,name:'Sum',as:undefined,parameters:[]}]),/Duplicate/);
  assert.deepEqual(Object.keys(managedGlobals(assembly,[])),[]);
});

test('managed bindings require safe names and explicit parameter lists without getters',()=>{
  const assembly = {bind(){ assert.fail('Unexpected bind'); }};
  for (const key of ['constructor','prototype','__proto__','caller','arguments','callee','a.b','bad name','','😀',null]) {
    for (const change of [{name:key},{as:key},...(key==='a.b' ? [] : [{type:key}])])
      assert.throws(()=>managedGlobals(assembly,[{...sum,...change}]),/Invalid managed/);
  }
  for (const type of ['Samples..Calculator','Samples.__proto__.Calculator','Samples.'])
    assert.throws(()=>managedGlobals(assembly,[{...sum,type}]),/Invalid managed/);
  for (const parameters of [undefined,null,'int',[1],[' '],new Array(1)])
    assert.throws(()=>managedGlobals(assembly,[{...sum,parameters}]),/managed parameter/);
  const getter = {get name(){ assert.fail('Unexpected getter'); }};
  assert.throws(()=>managedGlobals(assembly,[getter]),/binding data/);
  assert.throws(()=>managedGlobals(assembly,[Object.create(sum)]),/Invalid managed/);
  assert.throws(()=>managedGlobals(null,[sum]),/assembly/);
  assert.throws(()=>managedGlobals(assembly,sum),/bindings array/);
  assert.throws(()=>managedGlobals({bind:()=>null},[sum]),/bound managed method/);
});
