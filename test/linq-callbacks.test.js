import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

async function check(cases) {
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    using System.Collections.Generic;
    class Sample {
      int visits;
      IEnumerable<int> Source() { visits++; yield return 7; }
      public string Check(int index) {
        var a = Source();
        Func<int,int> s = null;
        Func<int,bool> p = null;
        Func<int,IEnumerable<int>> f = null;
        Func<int,int,int> r = null;
        try {
          switch(index) {
            ${cases.map(([code],i)=>'case '+i+': '+code+'; break;').join('\n')}
          }
        } catch (ArgumentNullException ex) { return ex.ParamName + "/" + visits; }
        return "missing exception";
      }
    }`, 'Sample');
  try {
    cases.forEach(([code,param],i)=>assert.equal(script.invoke('Check',i),param+'/0',code));
  } finally { script.dispose(); }
}

test('null predicates are distinguished from omitted callbacks before enumeration',()=>check([
  ['a.Any(p)','predicate'],['a.All(p)','predicate'],['a.Count(p)','predicate'],
  ['a.LongCount(p)','predicate'],['a.First(p)','predicate'],['a.Last(p)','predicate'],
  ['a.Single(p)','predicate'],['Enumerable.Any(a,p)','predicate'],['Array.Empty<int>().All(p)','predicate']
]));

test('deferred query operators validate selectors when called',()=>check([
  ['a.Where(p)','predicate'],['a.Select(s)','selector'],['a.SelectMany(f)','selector'],
  ['a.SelectMany(f,r)','collectionSelector'],['a.SelectMany(x=>a,r)','resultSelector'],
  ['a.OrderBy(s)','keySelector'],['a.OrderByDescending(s)','keySelector'],
  ['a.OrderBy(x=>x).ThenBy(s)','keySelector'],['a.OrderBy(x=>x).ThenByDescending(s)','keySelector'],
  ['Enumerable.Select(a,s)','selector'],['a.Join(a,s,s,r)','outerKeySelector'],
  ['a.GroupJoin(a,x=>x,s,(x,g)=>x)','innerKeySelector'],['a.Join(a,x=>x,x=>x,r)','resultSelector']
]));

test('aggregates and dictionary selectors report null arguments without evaluating a source',()=>check([
  ['a.Min(s)','selector'],['a.Max(s)','selector'],['a.Sum(s)','selector'],['a.Average(s)','selector'],
  ['a.ToDictionary(s)','keySelector'],['a.ToDictionary(x=>x,s)','elementSelector'],
  ['Enumerable.ToDictionary(a,x=>x,s)','elementSelector'],['a.ToLookup(s)','keySelector'],['a.GroupBy(s)','keySelector']
]));

test('typed null comparers select default comparison and parameterless overloads still work',async ()=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    using System.Collections.Generic;
    class Sample {
      public string Run() {
        var a = new int[] {7};
        IComparer<int> order = null;
        IEqualityComparer<int> equal = null;
        return $"{a.Any()}/{a.Count()}/{a.First()}/{a.Last()}/{a.Single()}/{a.Min(order)}/{a.ToDictionary(x=>x,equal).Count}";
      }
    }`, 'Sample');
  try { assert.equal(script.invoke('Run'),'True/1/7/7/7/7/1'); }
  finally { script.dispose(); }
});
