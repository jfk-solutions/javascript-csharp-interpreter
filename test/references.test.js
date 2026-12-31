import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter, createReference, isReference } from '../src/index.js';

test('typed ref and out arguments retain host storage across calls and disposal', () => {
  const script = new CSharpInterpreter().create(`
    class Sample {
      int Update(ref int count, out string text) {
        count += 3;
        text = $"Count {count}";
        return count;
      }
    }`);
  const count = createReference('System.Int32', 4);
  const text = createReference('string');
  assert.equal(count.modifier,'ref');
  assert.equal(text.modifier,'out');
  assert.throws(()=>text.get(),/Unassigned/);
  assert.equal(script.invoke('Update',count,text),7);
  assert.equal(text.get(),'Count 7');
  count.set(11);
  script.invoke('Update',count,text);
  script.dispose();
  assert.equal(count.get(),14);
  assert.equal(text.get(),'Count 14');
});

test('script arguments expose live typed aliases to host methods and expire with the instance', () => {
  let retained;
  const script = new CSharpInterpreter({globals:{
    Read(input,output) {
      assert.equal(isReference(input), true);
      assert.equal(isReference(output), true);
      assert.equal(input.type,'int');
      assert.equal(input.modifier,'ref');
      assert.equal(output.type,'string');
      assert.equal(output.modifier,'out');
      assert.throws(()=>output.get(),/Unassigned/);
      input.set(input.get()+1);
      output.set('ok');
      retained=input;
    }
  }}).create(`
    class Sample {
      string Run() {
        int count = 8;
        Read(ref count, out string status);
        return $"{status} {count}";
      }
    }`);
  assert.equal(script.invoke('Run'),'ok 9');
  assert.equal(retained.get(),9);
  script.dispose();
  assert.throws(()=>retained.get(),/disposed/);
  assert.throws(()=>retained.set(1),/disposed/);
});

test('incompatible modes and forged references are rejected without reading their properties', () => {
  let effects = 0;
  const fake = {
    get [Symbol.for('csharp.ref')]() { effects++; return true; },
    get() { effects++; },
    set() { effects++; }
  };
  const script = new CSharpInterpreter().create('class C { void M(ref int n) { n++; } }');
  assert.equal(isReference(fake),false);
  assert.equal(isReference(null),false);
  assert.throws(()=>script.invoke('M',fake),/wrong argument/);
  assert.throws(()=>script.invoke('M',createReference('int')),/wrong argument/);
  assert.throws(()=>script.invoke('M',createReference('string','4')),/wrong argument/);
  assert.equal(effects,0);
});

test('reference validation preserves the last good value and keeps API methods hidden', () => {
  const count = createReference('byte',9);
  assert.equal(Object.isFrozen(count),true);
  assert.deepEqual(Object.keys(count),[]);
  assert.throws(()=>count.set(256), RangeError);
  assert.throws(()=>count.set('1'), TypeError);
  assert.throws(()=>createReference('void'), TypeError);
  assert.throws(()=>createReference('int',null), TypeError);
  assert.equal(createReference('int?',null).get(),null);
  assert.equal(count.get(),9);
  const script = new CSharpInterpreter({globals:{Count:count}}).create('class C { void M() => Count.set(42); }');
  assert.throws(()=>script.invoke('M'), /References require/);
  assert.equal(count.get(),9);
});

test('a script can forward host references through another script method to CLR out/ref APIs', () => {
  const script = new CSharpInterpreter().create(`
    class Sample {
      bool Parse(out int n) => int.TryParse("23", out n);
      void Run(ref int[] items, out int n) {
        Parse(out n);
        Array.Resize(ref items, 3);
        items[2] = n;
      }
    }`);
  const array = createReference('int[]',[4,5]);
  const number = createReference('int');
  script.invoke('Run',array,number);
  assert.deepEqual(array.get(),[4,5,23]);
  assert.equal(number.get(),23);
});
