import assert from 'node:assert/strict';
import test from 'node:test';
import {CSharpInterpreter} from '../src/index.js';

async function fixture(t,body,options={}) {
  const out=[], err=[];
  const terminal={write:text=>out.push(text),writeError:text=>err.push(text)};
  const script=await new CSharpInterpreter({...options,providers:{console:terminal}}).createAsync(`
    using System;
    using System.IO;
    using System.Threading.Tasks;
    class Probe { ${body} }
  `,'Probe');
  t.after(()=>script.dispose());
  return {script,out,err};
}

test('Console and its two writers select char arrays and bounded slices',async t=>{
  const {script,out,err}=await fixture(t,`
    public void Run() {
      char[] data = { 'x', 'Ω', 'y', '!' };
      Console.Write(data);
      Console.WriteLine(data, 1, 2);
      Console.Out.Write(data, 2, 1);
      Console.Out.WriteLine(data, 4, 0);
      Console.Error.Write(data, 0, 1);
      Console.Error.WriteLine(new[] { 'Ω', '!' });
      Console.WriteLine((char[])null);
    }
  `,{environment:{platform:'Win32NT'}});
  script.invoke('Run');
  assert.deepEqual(out,['xΩy!','Ωy\r\n','y','\r\n','\r\n']);
  assert.deepEqual(err,['x','Ω!\r\n']);
});

test('Console keeps object array formatting distinct from char content and composite templates',async t=>{
  const {script,out,err}=await fixture(t,`
    public void Run() {
      Console.Write(new[] { "a", "b" });
      Console.WriteLine(new int[] { 1, 2 });
      Console.Out.Write((object)new char[] { 'a', 'b' });
      Console.Error.WriteLine("{0:X2} / {1}", (byte)10, true);
      Console.Write("{1} {0}", new object[] { "first", "second" });
    }
  `);
  script.invoke('Run');
  assert.deepEqual(out,['System.String[]','System.Int32[]\n','System.Char[]','second first']);
  assert.deepEqual(err,['0A / True\n']);
});

test('TextWriter async writes and flushes complete immediately in order',async t=>{
  const {script,out,err}=await fixture(t,`
    public async Task<bool> Run() {
      TextWriter writer = Console.Out;
      var first = writer.WriteAsync(new char[] { 'a', 'b', 'c' }, 1, 2);
      if (!first.IsCompletedSuccessfully) return false;
      await first;
      await writer.WriteLineAsync("done");
      writer.Flush();
      await writer.FlushAsync();
      await Console.Error.WriteAsync('!');
      await Console.Error.WriteLineAsync();
      await Console.Error.WriteLineAsync(new char[] { 'o', 'k' });
      Console.Error.Flush();
      return Console.Error.FlushAsync().IsCompletedSuccessfully;
    }
  `);
  assert.equal(await script.invoke('Run'),true);
  assert.deepEqual(out,['bc','done\n']);
  assert.deepEqual(err,['!','\n','ok\n']);
});

test('Console validates character ranges before invoking a sink or host accessor',async t=>{
  const {script,out}=await fixture(t,`
    public string Write(char[] data, int start, int count) {
      try { Console.Out.Write(data, start, count); return "ok"; }
      catch (ArgumentNullException ex) { return ex.ParamName; }
      catch (ArgumentOutOfRangeException ex) { return ex.ParamName; }
      catch (ArgumentException) { return "range"; }
    }
  `,{maxSteps:100});
  const data=['a','b'];
  assert.equal(script.invoke('Write',null,0,1),'buffer');
  assert.equal(script.invoke('Write',data,-1,1),'index');
  assert.equal(script.invoke('Write',data,0,-1),'count');
  assert.equal(script.invoke('Write',data,1,2),'range');
  let touched=false;
  Object.defineProperty(data,1,{get(){ touched=true; return 'b'; }});
  assert.throws(()=>script.invoke('Write',data,0,2),/Expected character data/);
  assert.equal(touched,false);
  assert.throws(()=>script.invoke('Write',Array(512).fill('a'),0,512),/Step limit/);
  assert.deepEqual(out,[]);
});
