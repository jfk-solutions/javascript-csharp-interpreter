import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { linq } from '../src/clr/linq.js';

test('indexed Where and Select pass the declared element and Int32 index to the lambda binder',()=>{
  const calls=[];
  const library=linq({
    tick(){},
    typedLambda(fn,...types) {
      calls.push([fn.name,...types.map(type=>type.declared ?? type)]);
      return fn;
    }
  });
  const rows=[8,9,10];
  const keep=(value,index)=>value-index===8 && index!==1;
  const project=(value,index)=>value+index;
  const source=library.member(rows,'Where',{call:true,receiverType:'IReadOnlyCollection<int>'}).get()(keep);
  const result=library.member(source,'Select',{call:true}).get()(project);
  assert.deepEqual(calls,[]);
  assert.deepEqual([...result],[8,11]);
  assert.deepEqual(calls,[['project','int','int'],['keep','int','int']]);
});

const source=`
  using System;
  using System.Linq;
  using System.Collections.Generic;
  class Indexed {
    public string[] Empty(int[] data) {
      IReadOnlyCollection<int> a = data;
      ICollection<int> b = data;
      var first = a.Where((n,i)=>n>=i).Select((n,i)=>n+i);
      var second = b.Select((n,i)=>n-i);
      return new[]{first.ToArray().GetType().Name,second.ToArray().GetType().Name};
    }
    public int[] Transform(int[] values) =>
      values.Where((n,i)=>(n+i)%3!=0).Select((n,i)=>n*3+i).ToArray();
    public int[] CheckedSelect(int[] values) =>
      values.Select((n,i)=>checked(n+i)).ToArray();
    public int[] CheckedWhere(int[] values) =>
      values.Where((n,i)=>checked(n+i)>=0).ToArray();
    public int[] Captured(int[] values) {
      int floor=1, shift=100;
      Func<int,int,bool> keep=(value,index)=>index>=floor;
      Func<int,int,int> map=(value,index)=>value+shift+index;
      var query=values.Where(keep).Select(map);
      var first=query.ToArray();
      values[0]=33;
      floor=0;
      shift=-5;
      return first.Concat(query).ToArray();
    }
  }`;

for (const diagnostics of [false,true]) {
  test('indexed projections preserve type, Int32 overflow and captures with diagnostics '+diagnostics,async t=>{
    const app=await new CSharpInterpreter({diagnostics}).createAsync(source);
    t.after(()=>app.dispose());
    assert.deepEqual(app.invoke('Empty',[]),['Int32[]','Int32[]']);
    const values=Array.from({length:96},(_,i)=>i%5===0 ? 2147483647 : i-42);
    const expected=values.filter((value,index)=>((value+index)|0)%3!==0)
      .map((value,index)=>(value*3+index)|0);
    // Warm both closures before changing the captured locals. A cached plan
    // must read their current cells and restart each operator's index at zero.
    const captured=Array.from({length:64},(_,i)=>i+1);
    const first=captured.slice(1).map((value,index)=>value+100+index);
    const second=captured.map((value,index)=>(index===0 ? 33 : value)-5+index);
    for (let pass=0;pass<2;pass++) {
      assert.deepEqual(app.invoke('Transform',values),expected);
      assert.deepEqual(app.invoke('Captured',captured.slice()),first.concat(second));
    }
    const overflow=[...new Array(64).fill(1),2147483647];
    for (const method of ['CheckedSelect','CheckedWhere'])
      assert.throws(()=>app.invoke(method,overflow),error=>error.value?.Name==='OverflowException');
  });
}
