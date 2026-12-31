import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { ioErrors } from '../src/clr/io-errors.js';
import { isStringWriter } from '../src/clr/string-writer.js';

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
