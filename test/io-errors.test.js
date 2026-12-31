import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { ioErrors } from '../src/clr/io-errors.js';
import { isStringWriter } from '../src/clr/string-writer.js';

async function readerScript(t,methods,options) {
  const instance = await new CSharpInterpreter(options).createAsync(`
    using System;
    using System.IO;
    using System.Threading.Tasks;
    class Probe { ${methods} }
  `,'Probe');
  t.after(()=>instance.dispose());
  return instance;
}

test('StringReader consumes UTF-16 code units and distinguishes empty lines from EOF',async t=>{
  const sample = await readerScript(t,`
    bool Read(string text) {
      using var reader = new StringReader(text);
      return reader.Peek() == 0xD83D && reader.Read() == 0xD83D && reader.Read() == 0xDE80
        && reader.ReadLine() == "" && reader.ReadLine() == "one" && reader.ReadLine() == ""
        && reader.ReadLine() == "two" && reader.ReadLine() == null
        && reader.Peek() == -1 && reader.Read() == -1 && reader.ReadToEnd() == "";
    }
    string Tail(string text) {
      using var reader = new System.IO.StringReader(text);
      reader.ReadLine();
      return reader.ReadToEnd();
    }
  `);
  assert.equal(sample.invoke('Read','🚀\r\none\r\r\ntwo'),true);
  assert.equal(sample.invoke('Tail','header\nbody\r\n'), 'body\r\n');
  assert.equal(sample.invoke('Tail',''), '');
});

test('StringReader fills character arrays and managed span slices, including short reads',async t=>{
  const sample = await readerScript(t,`
    bool Read() {
      using var reader = new StringReader("abcdef");
      char[] buffer = "----".ToCharArray();
      if (reader.Read(buffer,1,2) != 2 || new string(buffer) != "-ab-") return false;
      Span<char> span = stackalloc char[4];
      if (reader.ReadBlock(span.Slice(1,2)) != 2 || span[1] != 'c' || span[2] != 'd') return false;
      return reader.ReadBlock(buffer,0,4) == 2 && new string(buffer) == "efb-"
        && reader.Read(buffer,4,0) == 0 && reader.ReadBlock(span) == 0;
    }
  `);
  assert.equal(sample.invoke('Read'),true);
});

test('StringReader async methods share a single cursor with synchronous reads',async t=>{
  const sample = await readerScript(t,`
    async Task<string> Read(string input) {
      using var reader = new StringReader(input);
      string first = await reader.ReadLineAsync();
      char[] buffer = new char[4];
      int n = await reader.ReadAsync(buffer,0,1);
      n += await reader.ReadBlockAsync(buffer,1,3);
      int next = reader.Peek();
      string tail = await reader.ReadToEndAsync();
      string end = await reader.ReadLineAsync();
      return first + ":" + n + ":" + new string(buffer) + ":" + next + ":" + tail + ":" + (end == null);
    }
  `);
  assert.equal(await sample.invoke('Read','head\r\n1234XYZ'),'head:4:1234:88:XYZ:True');
});

test('StringReader rejects invalid destinations and retains its cursor, then closes idempotently',async t=>{
  const sample = await readerScript(t,`
    int Validate() {
      int count = 0;
      try { new StringReader(null); } catch (ArgumentNullException) { count++; }
      var r = new StringReader("abc");
      var chars = new char[1];
      try { r.Read(null,0,0); } catch (ArgumentNullException) { count++; }
      try { r.Read(chars,-1,1); } catch (ArgumentOutOfRangeException) { count++; }
      try { r.ReadBlock(chars,1,1); } catch (ArgumentException) { count++; }
      if (r.Read() == 97) count++;
      r.Close();
      r.Dispose();
      try { r.ReadToEnd(); } catch (ObjectDisposedException) { count++; }
      return count;
    }
  `);
  assert.equal(sample.invoke('Validate'),6);
});

test('StringReader never coerces host input or writes through accessors and respects execution limits',async t=>{
  let touched = false;
  const reader = ioErrors().classes.StringReader;
  assert.throws(()=>reader({toString(){touched=true; return 'text';}}),/Expected a string/);
  const dest = Object.defineProperty([],0,{set(){touched=true;}});
  assert.throws(()=>reader('text').Read(dest,0,1),/writable character/);
  assert.equal(touched,false);
  assert.throws(()=>reader('a'.repeat(1048577)),/String limit/);
  const sample = await readerScript(t,'string Line(string text) => new StringReader(text).ReadLine();',{maxSteps:60});
  assert.throws(()=>sample.invoke('Line','x'.repeat(200)),/limit/i);
});

test('StringWriter shares a builder, uses the configured newline and retains text after disposal', async () => {
  const instance = await new CSharpInterpreter({environment:{platform:'Win32NT'}}).createAsync(`
    using System;
    using System.Text;
    using System.IO;
    class Probe {
      string Run() {
        var buffer = new StringBuilder("prefix:");
        var writer = new StringWriter(buffer);
        writer.WriteLine("{0:X4}", 255);
        writer.NewLine = "|";
        writer.Write(new char[] {'x','y','z'}, 1, 2);
        writer.WriteLine();
        writer.Flush();
        writer.GetStringBuilder().Append(writer.Encoding.WebName);
        writer.Dispose();
        writer.Close();
        try { writer.Write("ignored"); }
        catch (ObjectDisposedException) { return buffer.ToString() == writer.ToString() ? writer.ToString() : "copy"; }
        return "open";
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Run'),'prefix:00FF\r\nyz|utf-16');
});

test('StringWriter rejects foreign or unbranded builders and bounds the output', () => {
  const context = {}, other = {};
  const writer = ioErrors(context).classes.StringWriter();
  assert.equal(isStringWriter(writer,context),true);
  assert.equal(isStringWriter(writer,other),false);
  assert.equal(isStringWriter({Write() {}},context),false);
  assert.throws(() => ioErrors(other).classes.StringWriter(writer.GetStringBuilder()),/local StringBuilder/);
  assert.throws(() => ioErrors(context).classes.StringWriter({Append() {}}),/local StringBuilder/);
  writer.Write('a'.repeat(1048576));
  assert.throws(() => writer.Write('b'),RangeError);
});

test('System.IO errors preserve inner exceptions and inherit separately from SystemException', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.IO;
    class Probe {
      string Run() {
        try { throw new InvalidDataException("bad data", new IOException("source")); }
        catch (IOException) { return "wrong hierarchy"; }
        catch (SystemException error) {
          if (!(error.InnerException is IOException)) return "missing cause";
          return error.GetBaseException().Message + "/" + error.ToString();
        }
      }
    }`, 'Probe');
  assert.match(instance.invoke('Run'), /^source\/System\.IO\.InvalidDataException: bad data\n ---> System\.IO\.IOException: source/);
});

test('qualified exception construction works without enabling filesystem access', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    class Probe {
      string Message() => new System.IO.IOException().Message;
      string File() => System.IO.File.ReadAllText("x");
      string Path() => System.IO.Path.Combine("a","b");
    }`, 'Probe');
  assert.equal(instance.invoke('Message'),'I/O error occurred.');
  assert.throws(() => instance.invoke('File'), /Unavailable member: File/);
  assert.throws(() => instance.invoke('Path'), /Unavailable member: Path/);
});
