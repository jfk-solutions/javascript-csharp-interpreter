import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = `
  using System;
  using System.Threading.Tasks;
  class Reader {
    public string Line() => Console.ReadLine();
    public int Read() => Console.Read();
    public int Peek() => Console.In.Peek();
    public int Next() => Console.In.Read();
    public string NextLine() => Console.In.ReadLine();
    public string Rest() => Console.In.ReadToEnd();
    public async Task<string> LineAsync() => await Console.In.ReadLineAsync();
    public async Task<string> RestAsync() => await Console.In.ReadToEndAsync();
    public int Part(char[] dst,int start,int count) => Console.In.Read(dst,start,count);
    public int Block(char[] dst,int start,int count) {
      var input = Console.In;
      return input.ReadBlock(dst,start,count);
    }
    public async Task<int> PartAsync(char[] dst,int start,int count) =>
        await Console.In.ReadAsync(dst,start,count);
    public async Task<int> BlockAsync(char[] dst,int start,int count) =>
        await Console.In.ReadBlockAsync(dst,start,count);
    public string Report() => Line() + "/" + NextLine() + "/" + Rest();
    public async Task<string> Mixed() {
      var input = Console.In;
      string first = input.ReadLine();
      string second = await input.ReadLineAsync();
      return first + "/" + second + "/" + Console.ReadLine();
    }
  }`;

async function reader(t,provider) {
  const app = await new CSharpInterpreter({
    providers:{console:provider},environment:{platform:'Win32NT'}
  }).createAsync(source);
  t.after(()=>app.dispose());
  return app;
}

function input(method,values,asynchronous) {
  let index = 0;
  function pull(signal) {
    assert.ok(signal instanceof AbortSignal);
    assert.equal(signal.aborted,false);
    assert.ok(index<values.length,'provider called after EOF');
    return values[index++];
  }
  return {[method]:asynchronous ? async signal=>pull(signal) : pull};
}

for (const asynchronous of [false,true]) {
  const mode = asynchronous ? 'asynchronous' : 'synchronous';

  test(mode+' readLine without write supplies one cursor and the configured line ending',async t=>{
    const app = await reader(t,input('readLine',['first','','ab','tail',null],asynchronous));
    assert.equal(await app.invoke('Line'),'first');
    assert.equal(await app.invoke('LineAsync'),'');
    assert.equal(await app.invoke('Peek'),97);
    assert.equal(await app.invoke('Peek'),97);
    assert.equal(await app.invoke('Read'),97);
    assert.equal(await app.invoke('NextLine'),'b');
    assert.equal(await app.invoke('RestAsync'),'tail\r\n');
    assert.equal(await app.invoke('Line'),null);
    assert.equal(await app.invoke('Next'),-1);
    assert.equal(await app.invoke('Rest'),'');
  });

  test(mode+' chunks handle split CRLF, standalone CR and LF, and unterminated final text',async t=>{
    const app = await reader(t,input('read',['ab\r','\n\r','\nC','D\nE\r','F',null],asynchronous));
    assert.equal(await app.invoke('Line'),'ab');
    assert.equal(await app.invoke('LineAsync'),'');
    assert.equal(await app.invoke('Peek'),67);
    assert.equal(await app.invoke('Read'),67);
    assert.equal(await app.invoke('Next'),68);
    assert.equal(await app.invoke('NextLine'),'');
    assert.equal(await app.invoke('Line'),'E');
    assert.equal(await app.invoke('NextLine'),'F');
    assert.equal(await app.invoke('LineAsync'),null);
    assert.equal(await app.invoke('Peek'),-1);
    assert.equal(await app.invoke('Read'),-1);
    assert.equal(await app.invoke('RestAsync'),'');
  });

  test(mode+' chunk reads preserve original delimiters in ReadToEnd and resume helpers in order',async t=>{
    const app = await reader(t,input('read',['a\nb','b\r','\nc\r','\nd\n','e',null],asynchronous));
    assert.equal(await app.invoke('Report'),'a/bb/c\r\nd\ne');
    assert.equal(await app.invoke('NextLine'),null);
  });

  for (const suffix of ['', 'Async']) {
    test(mode+' input distinguishes Read'+suffix+' from ReadBlock'+suffix+' across chunks',async t=>{
      const app = await reader(t,input('read',['head\r','\n','','ab','c','d','efg','h',null],asynchronous));
      const buffer = Array(6).fill('.');
      assert.equal(await app.invoke('Line'),'head');
      assert.equal(await app.invoke('Part'+suffix,buffer,1,4),2);
      assert.equal(buffer.join(''),'.ab...');
      assert.equal(await app.invoke('Block'+suffix,buffer,1,4),4);
      assert.equal(buffer.join(''),'.cdef.');
      assert.equal(await app.invoke('Peek'),103);
      assert.equal(await app.invoke('Block'+suffix,buffer,2,4),2);
      assert.equal(buffer.join(''),'.cghf.');
      assert.equal(await app.invoke('Part'+suffix,buffer,1,2),0);
      assert.equal(await app.invoke('Block'+suffix,buffer,1,2),0);
      assert.equal(buffer.join(''),'.cghf.');
    });
  }
}

test('buffer validation and empty reads leave the provider and destination untouched',async t=>{
  let requests = 0;
  const app = await reader(t,{async read(){ requests++; return 'text'; }});
  const buffer = ['-','-'];
  for (const method of ['Part','Block','PartAsync','BlockAsync']) {
    for (const [dst,start,count,name,param] of [
      [null,0,1,'ArgumentNullException','buffer'],
      [buffer,-1,1,'ArgumentOutOfRangeException','index'],
      [buffer,0,-1,'ArgumentOutOfRangeException','count'],
      [buffer,1,2,'ArgumentException']
    ]) {
      await assert.rejects(async()=>app.invoke(method,dst,start,count),
        error=>error.value?.Name===name && (!param || error.value.ParamName===param));
    }
    assert.equal(await app.invoke(method,buffer,2,0),0);
  }
  assert.equal(requests,0);
  assert.equal(buffer.join(''),'--');
  assert.equal(await app.invoke('Part',buffer,0,2),2);
  assert.equal(buffer.join(''),'te');
});

test('buffer reads reject read-only slots and recheck a changed destination after suspension',async t=>{
  let reply, writes = 0;
  const app = await reader(t,{read(){ return new Promise(resolve=>{ reply = resolve; }); }});
  await assert.rejects(async()=>app.invoke('Part',Object.freeze(['-']),0,1),/writable character/);
  assert.equal(reply,undefined);
  const buffer = ['-'];
  const pending = app.invoke('BlockAsync',buffer,0,1);
  Object.defineProperty(buffer,0,{set(){ writes++; }});
  reply('z');
  await assert.rejects(pending,/writable character/);
  assert.equal(writes,0);
  assert.equal(await app.invoke('Read'),122);
});

for (const method of ['Part','Block','PartAsync','BlockAsync']) {
  test('disposing a pending '+method+' ignores a late reply without writing to the destination',async t=>{
    let signal, reply;
    const app = await reader(t,{read(abort){
      signal = abort;
      return new Promise(resolve=>{ reply = resolve; });
    }});
    const buffer = ['-','-'];
    const pending = app.invoke(method,buffer,0,2);
    assert.ok(pending instanceof Promise);
    const rejected = assert.rejects(pending,/disposed/i);
    app.dispose();
    assert.equal(signal.aborted,true);
    reply('ab');
    await rejected;
    assert.equal(buffer.join(''),'--');
  });
}

test('Read and Peek expose UTF-16 code units and ReadToEndAsync continues at the same offset',async t=>{
  const app = await reader(t,input('read',['\ud83d','\ude00x\n','y\r\nz',null],true));
  assert.equal(await app.invoke('Next'),0xd83d);
  assert.equal(await app.invoke('Peek'),0xde00);
  assert.equal(await app.invoke('Read'),0xde00);
  assert.equal(await app.invoke('RestAsync'),'x\ny\r\nz');
  assert.equal(await app.invoke('Read'),-1);
});

test('a saved Console.In and Console.ReadLine share the chunk source when both callbacks exist',async t=>{
  const app = await reader(t,{
    ...input('read',['one\ntwo\n','three',null],true),
    readLine(){ assert.fail('chunk reader already supplies lines'); }
  });
  assert.equal(await app.invoke('Mixed'),'one/two/three');
  assert.equal(await app.invoke('Line'),null);
});

test('disposal aborts a pending console read even when the provider never settles',async t=>{
  let signal;
  const app = await reader(t,{
    readLine(abort) {
      signal = abort;
      return new Promise(()=>{});
    }
  });
  const pending = app.invoke('Line');
  assert.ok(pending instanceof Promise);
  assert.equal(signal.aborted,false);
  app.dispose();
  await assert.rejects(pending,/disposed/i);
  assert.equal(signal.aborted,true);
});
