import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

function script(body, options) {
  return new CSharpInterpreter(options).create('class Sample {' + body + '}');
}

test('loop scopes, continue/update and break propagate to their nearest construct', () => {
  const instance = script(`
    int Run() {
      int n = 0, m = 1;
      for (int i = 0, j = 4; i < j; i++, j--) {
        if (i == 0) continue;
        n += j;
      }
      int i = 8;
      do { n++; } while (n < 5);
      int[] input = { 1, 2, 3, 4 };
      foreach (int value in input) {
        switch (value) {
          case 1:
          case 2: n += value; break;
          case 3: continue;
          default: n += 4; break;
        }
        m++;
      }
      return n * 100 + i * 10 + m;
    }
  `);
  assert.equal(instance.invoke('Run'),1284);
});

test('local functions capture values and can be called before declaration', () => {
  const instance = script(`
    int Run() {
      int scale = 3;
      return Total(4);
      int Total(int value) => value == 0 ? 0 : scale + Total(value - 1);
    }
  `);
  assert.equal(instance.invoke('Run'),12);
});

test('foreach supports deconstruction, switch guards and scoped bindings', () => {
  const instance = script(`
    int Run() {
      int n = 0;
      foreach (var (a,b) in Pairs) {
        switch (a) {
          case int i when i > 0: n += i * b; break;
          default: n--; break;
        }
      }
      return n;
    }
  `, {globals:{Pairs:new Map([[2,3],[-1,4],[5,4]])}});
  assert.equal(instance.invoke('Run'),25);
});

test('typed and inferred tuple declarations support discards', () => {
  const instance = script(`
    int Run() {
      (int a, int b) = (2, 4);
      var (_, c) = (a, a + b);
      return c;
    }
  `);
  assert.equal(instance.invoke('Run'),6);
});

test('script catches, rethrows and finally preserve control flow and dispose in reverse order', () => {
  const log = [];
  const instance = script(`
    int Run() {
      using var outer = new Resource("outer");
      try {
        using (var inner = new Resource("inner")) {
          try { throw new Exception("failure"); }
          catch { throw; }
        }
      } catch (Exception e) when (e.Message == "failure") {
        Log(e.Message);
        return 7;
      } finally { Log("finally"); }
    }
  `, {
    globals:{Log:s=>log.push(s)},
    classes:{Resource:name=>({Dispose:()=>log.push(name)})}
  });
  assert.equal(instance.invoke('Run'),7);
  assert.deepEqual(log,['inner','failure','finally','outer']);
});

test('yield return and yield break restart at the original arguments for each enumeration', () => {
  const instance = script(`
    IEnumerable<int> Run(int i) {
      for (; i < 10; i++) {
        if (i == 3) yield break;
        yield return i;
      }
    }
  `);
  const sequence = instance.invoke('Run',0);
  assert.deepEqual([...sequence],[0,1,2]);
  assert.deepEqual([...sequence],[0,1,2]);
});

test('iterator execution is lazy and unwinds using and finally on early exit', () => {
  const log = [];
  const instance = script(`
    int Transform(int n) => n * 2;
    IEnumerable<int> Values() {
      using var resource = new Resource();
      try {
        Log("started");
        yield return Transform(3);
        Log("tail");
        yield return 7;
      } finally { Log("finally"); }
    }
    int First() {
      foreach (int i in Values()) return i;
      return 0;
    }
  `, {
    globals:{Log:s=>log.push(s)},
    classes:{Resource:()=>({Dispose:()=>log.push('disposed')})}
  });
  const sequence = instance.invoke('Values');
  assert.deepEqual(log,[]);
  assert.equal(instance.invoke('First'),6);
  assert.deepEqual(log,['started','finally','disposed']);
  log.length = 0;
  const iterator = sequence[Symbol.iterator]();
  assert.equal(iterator.next().value,6);
  assert.deepEqual(log,['started']);
  iterator.return();
  assert.deepEqual(log,['started','finally','disposed']);
  log.length = 0;
  assert.deepEqual([...sequence],[6,7]);
  assert.deepEqual(log,['started','tail','finally','disposed']);
});

test('iterators share budgets, support explicit enumeration and honor disposal', () => {
  const instance = script(`
    IEnumerable<int> Forever() { while (true) yield return 42; }
    int First() {
      using var cursor = Forever().GetEnumerator();
      return cursor.MoveNext() ? cursor.Current : 0;
    }
    void Exhaust() { foreach (var i in Forever()) { } }
  `,{maxSteps:100});
  assert.equal(instance.invoke('First'),42);
  assert.throws(()=>instance.invoke('Exhaust'),/Step limit/);
  const sequence = instance.invoke('Forever');
  assert.throws(()=>Array.from(sequence),/Step limit/);
  const iterator = sequence[Symbol.iterator]();
  assert.equal(iterator.next().value,42);
  instance.dispose();
  assert.throws(()=>iterator.next(),/disposed/);
});

test('LINQ stops and closes an infinite nested iterator after Take', async () => {
  const log = [];
  const instance = await new CSharpInterpreter({maxSteps:500, globals:{Log:s=>log.push(s)}})
    .createAsync(`
      using System.Linq;
      class Sample {
        IEnumerable<int> Source() {
          try { for (int n = 0;; n++) yield return n; }
          finally { Log("closed"); }
        }
        int[] Run() {
          IEnumerable<int> Double() {
            foreach (var n in Source()) yield return n * 2;
          }
          return Double().Take(3).ToArray();
        }
      }
    `);
  assert.deepEqual(instance.invoke('Run'),[0,2,4]);
  assert.deepEqual(log,['closed']);
});

test('catch cannot bypass budgets, read hidden host capabilities or suppress engine errors', () => {
  const instance = script(`
    void Forever() { try { for (;;) ; } catch { } }
    void Again() { repeat: goto repeat; }
    void Hidden() { try { window.alert(); } catch { } }
  `,{maxSteps:100});
  assert.throws(()=>instance.invoke('Forever'),/Step limit/);
  assert.throws(()=>instance.invoke('Again'),/Step limit/);
  assert.throws(()=>instance.invoke('Hidden'),/Unavailable/);
});

test('goto exits inner scopes and goto case/default select the requested section', () => {
  const instance = script(`
    int Run() {
      int n = 0;
      repeat:
      n++;
      int current = n;
      if (current < 3) goto repeat;
      switch (n) {
        case 3: n += 2; goto case 1;
        case 1: n += 4; goto default;
        default: n += 1; goto done;
      }
      done: return n;
    }
  `);
  assert.equal(instance.invoke('Run'),10);
});

test('foreach walks rectangular arrays in row-major order and disposes custom enumerators', () => {
  let index = 0, closed = false;
  const instance = script(`
    int Run() {
      int n = 0;
      var grid = new int[,] { { 1, 2 }, { 3, 4 } };
      foreach (int i in grid) n = n * 10 + i;
      foreach (var value in Feed) {
        n += value;
        if (value == 2) break;
      }
      return n;
    }
  `, {globals:{Feed:{
    GetEnumerator:()=>({
      MoveNext:()=>++index < 10,
      get Current() { return index; },
      Dispose:()=>{ closed = true; }
    })
  }}});
  assert.equal(instance.invoke('Run'),1237);
  assert.equal(closed,true);
});

test('labeled continue and break leave nested switches and loops', () => {
  const instance = script(`
    int Run() {
      int n = 0;
      outer: for (int i = 0; i < 10; i++) {
        while (true) {
          switch (++n) {
            case 1: continue outer;
            default: break outer;
          }
        }
      }
      return n;
    }
  `);
  assert.equal(instance.invoke('Run'),2);
});

test('unsafe and fixed syntax never grant pointer access', () => {
  const instance = script(`
    void Run(int[] a) { unsafe { fixed (int* p = a) { *p = 10; } } }
  `);
  assert.throws(()=>instance.invoke('Run',[1]),/unsafe/i);
});

test('checked and unchecked blocks scope integer overflow detection', () => {
  const instance = script(`
    int Run(int n) { checked { return n + 1; } }
    int Wrap(int n) { checked { unchecked { int value = n; value++; return value; } } }
  `);
  assert.equal(instance.invoke('Run',2),3);
  assert.throws(()=>instance.invoke('Run',2147483647),/overflow/i);
  assert.equal(instance.invoke('Wrap',2147483647),-2147483648);
});

test('ref locals and ref foreach update the original storage and enforce readonly', () => {
  const instance = script(`
    int Run(int[] a) {
      ref int item = ref a[0];
      item++;
      foreach (ref var cell in a) cell *= 2;
      scoped ref readonly int alias = ref item;
      return alias;
    }
    void Fail(int[] a) {
      ref readonly int item = ref a[0];
      item++;
    }
  `);
  const data = [1,3];
  assert.equal(instance.invoke('Run',data),4);
  assert.deepEqual(data,[4,6]);
  assert.throws(()=>instance.invoke('Fail',data),/assignment/i);
  assert.deepEqual(data,[4,6]);
});

test('generic local functions accept attributes and type constraints', () => {
  const instance = script(`
    int Run() {
      [Marker]
      static T Echo<T>(T value) where T : struct => value;
      return Echo<int>(42);
    }
  `);
  assert.equal(instance.invoke('Run'),42);
});
