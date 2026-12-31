import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { ioErrors } from '../src/clr/io-errors.js';
import { readLocalText } from '../src/clr/string-reader.js';

test('local text access consumes the remaining input only for readers in the same interpreter',()=>{
  const context = {}, other = {};
  const {StringReader,StreamReader,MemoryStream} = ioErrors(context).classes;
  const source = 'head\r\n<item>Ω</item>';
  const bytes = new TextEncoder().encode(source);
  const stream = MemoryStream(bytes);
  const readers = [StringReader(source),StreamReader(stream)];
  assert.equal(readLocalText(stream,context),undefined);
  for (const reader of readers) {
    assert.equal(readLocalText(reader,other),undefined);
    assert.equal(readLocalText(Object.create(reader),context),undefined);
    assert.equal(reader.ReadLine(),'head');
    assert.equal(readLocalText(reader,context),'<item>Ω</item>');
    assert.equal(readLocalText(reader,context),'');
    reader.Close();
    assert.throws(()=>readLocalText(reader,context),e=>e.value?.Name==='ObjectDisposedException');
  }
});

test('local text access ignores host getters, method copies and paths and charges the reader budget',()=>{
  let touched = false, remaining = 4;
  const context = {tick(){ if (--remaining < 0) throw new RangeError('Step limit'); }};
  const reader = ioErrors(context).classes.StringReader('12345');
  const fake = {
    get ReadToEnd(){ touched = true; return reader.ReadToEnd; },
    get BaseStream(){ touched = true; return {}; },
    toString(){ touched = true; return ''; }
  };
  for (const value of [fake,{...reader},'blocked.xml',null]) {
    assert.equal(readLocalText(value,context),undefined);
  }
  assert.equal(touched,false);
  assert.equal(remaining,4);
  assert.throws(()=>readLocalText(reader,context),/Step limit/);
});

async function fixture(t,body,options) {
  const instance = await new CSharpInterpreter(options).createAsync(`
    using System;
    using System.IO;
    using System.Text;
    using System.Threading.Tasks;
    class Probe { ${body} }
  `,'Probe');
  t.after(()=>instance.dispose());
  return instance;
}

test('virtual StreamWriter truncates on open, publishes on flush and appends in an isolated UTF-8 overlay',async t=>{
  const entries = [['/data/log','old']];
  const options = {virtualFiles:entries,virtualWritable:true,virtualWorkingDirectory:'/data',
    virtualPathAliases:{'%DATA%':'/data'},environment:{platform:'Win32NT'}};
  const script = await fixture(t,`
    async Task<string> Run() {
      var first = new StreamWriter("log");
      first.WriteLine("{0:X2}",15);
      if (File.ReadAllText("log")!="") return "not buffered";
      first.Flush();
      if (first.BaseStream.Position!=4) return "bad position";
      first.Write("Ω");
      var before = File.ReadAllText("log");
      await first.DisposeAsync();
      if (first.BaseStream.CanWrite) return "still open";
      using (var next = new StreamWriter("%DATA%/log",true,Encoding.UTF8,256)) {
        next.AutoFlush = true;
        await next.WriteLineAsync("!");
        if (next.BaseStream.Length!=9) return "bad UTF-8 length";
      }
      using var read = new StreamReader("log");
      return before + "|" + read.ReadToEnd();
    }
  `,options);
  const other = await fixture(t,'string Read()=>File.ReadAllText("log");',options);
  assert.equal(await script.invoke('Run'),'0F\r\n|0F\r\nΩ!\r\n');
  assert.equal(other.invoke('Read'),'old');
  assert.deepEqual(entries,[['/data/log','old']]);
});

test('virtual StreamWriter rejects unmounted and read-only paths and validates before truncating',async t=>{
  const body = `
    void Open(string path) { using var w = new StreamWriter(path); w.Write("new"); }
    void Append(string path) { using var w = new StreamWriter(path,true); }
    void Size() { using var w = new StreamWriter("log",false,Encoding.UTF8,0); }
    void Codec(object codec) { using var w = new StreamWriter("log",false,codec); }
    void Unicode() { using var w = new StreamWriter("log",false,Encoding.Unicode); }
    string Read()=>File.ReadAllText("log");
  `;
  const virtualFiles = [['log','old'],['hidden'],['folder/']];
  for (const options of [{},{virtualFiles}]) {
    const app = await fixture(t,body,options);
    assert.throws(()=>app.invoke('Open','log'),/local MemoryStream/);
  }
  let touched = false;
  const fake = {get WebName(){ touched=true; return 'utf-8'; }};
  const app = await fixture(t,body,{virtualFiles,virtualWritable:true});
  assert.throws(()=>app.invoke('Open','../log'),/virtual root/);
  assert.throws(()=>app.invoke('Open','missing/log'),/directory not found/);
  assert.throws(()=>app.invoke('Open','folder'),/directory as a file/);
  assert.throws(()=>app.invoke('Append','hidden'),/content was not provided/);
  assert.throws(()=>app.invoke('Size'),/Invalid buffer size/);
  assert.throws(()=>app.invoke('Codec',fake),/Expected encoding/);
  assert.throws(()=>app.invoke('Unicode'),/UTF-8/);
  assert.equal(app.invoke('Read'),'old');
  assert.equal(touched,false);
});

test('StreamWriter buffers UTF-8 by default and closes its underlying memory stream',async t=>{
  const script = await fixture(t,`
    string Render() {
      var stream = new MemoryStream();
      var writer = new StreamWriter(stream);
      writer.NewLine = "|";
      writer.WriteLine("{0:X2}",10);
      if (stream.Length != 0 || writer.BaseStream != stream) return "not buffered";
      writer.AutoFlush = true;
      if (stream.Length != 3) return "not flushed";
      writer.Write("xΩy".ToCharArray(),1,1);
      writer.Dispose();
      writer.Close();
      try { writer.Write("closed"); }
      catch (ObjectDisposedException) { return stream.CanWrite ? "open" : Convert.ToHexString(stream.ToArray()); }
      return "unexpected";
    }
  `);
  assert.equal(script.invoke('Render'),'30417CCEA9');
});

test('explicit preambles, appending, UTF-16 detection and leaveOpen round-trip',async t=>{
  const script = await fixture(t,`
    string RoundTrip() {
      var data = new MemoryStream();
      using (var first = new StreamWriter(data,Encoding.BigEndianUnicode,128,true)) {
        first.WriteLine("head");
      }
      using (var second = new StreamWriter(data,Encoding.BigEndianUnicode,128,true)) {
        second.Write("Ω");
      }
      data.Position = 0;
      var reader = new StreamReader(data,Encoding.ASCII,true,128,true);
      if (reader.Peek() != 104 || reader.CurrentEncoding.CodePage != 1201) return "detection failed";
      string head = reader.ReadLine();
      var chars = new char[3];
      int n = reader.ReadBlock(chars,1,2);
      if (!reader.EndOfStream || reader.Read() != -1) return "unexpected data";
      reader.Dispose();
      return head + ":" + n + ":" + chars[1] + ":" + data.CanRead;
    }
  `);
  assert.equal(script.invoke('RoundTrip'),'head:1:Ω:True');
});

test('stream reader discards read-ahead data after seeking and async methods advance the cursor',async t=>{
  const script = await fixture(t,`
    async Task<string> Run() {
      var stream = new MemoryStream();
      var writer = new StreamWriter(stream,new UTF8Encoding(false),256,true);
      await writer.WriteLineAsync("before");
      await writer.WriteAsync("after");
      await writer.FlushAsync();
      stream.Position = 0;
      var reader = new StreamReader(stream);
      string first = await reader.ReadLineAsync();
      reader.BaseStream.Position = 0;
      reader.DiscardBufferedData();
      string all = await reader.ReadToEndAsync();
      reader.Close();
      return first + ":" + all + ":" + stream.CanRead;
    }
  `,{environment:{newLine:'\n'}});
  assert.equal(await script.invoke('Run'),'before:before\nafter:False');
});

test('text streams refuse path strings, forged streams and encodings without invoking host getters',async t=>{
  let touched = false;
  const fake = {
    get Read(){ touched=true; return null; },
    get Write(){ touched=true; return null; },
    get GetBytes(){ touched=true; return null; },
    get GetString(){ touched=true; return null; }
  };
  const script = await fixture(t,`
    object Reader(object value) => new StreamReader(value);
    object Writer(object value) => new StreamWriter(value);
    object Invalid() => new StreamWriter(new MemoryStream(),Fake);
    object Make() => new MemoryStream();
  `,{globals:{Fake:fake}});
  const other = await fixture(t,'object Make() => new MemoryStream();');
  for (const value of ['blocked.xml',fake,other.invoke('Make')]) {
    assert.throws(()=>script.invoke('Reader',value),/local MemoryStream/);
    assert.throws(()=>script.invoke('Writer',value),/local MemoryStream/);
  }
  assert.throws(()=>script.invoke('Invalid'),/Expected encoding/);
  assert.equal(touched,false);
});
