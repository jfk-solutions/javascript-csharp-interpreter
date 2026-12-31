import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { getMemoryStream, memoryStream } from '../src/clr/memory-stream.js';

test('MemoryStream async methods publish completed tasks and share the synchronous cursor', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.IO;
    using System.Threading;
    using System.Threading.Tasks;
    class Probe {
      async Task<byte[]> Run() {
        var src = new MemoryStream(new byte[] {1,2,3,4});
        var dst = new MemoryStream();
        var bytes = new byte[3];
        var first = src.ReadAsync(bytes,1,2,CancellationToken.None);
        if (!first.IsCompletedSuccessfully || first.Result != 2 || src.Position != 2) return null;
        await dst.WriteAsync(bytes,1,await first);
        await src.CopyToAsync(dst,2,CancellationToken.None);
        await dst.FlushAsync();
        if (src.ReadByte() != -1) return null;
        dst.Position = 0;
        if (await dst.ReadAsync(bytes) != 3 || bytes[2] != 3) return null;
        await dst.WriteAsync(bytes,CancellationToken.None);
        await dst.DisposeAsync();
        var closed = dst.ReadAsync(bytes,0,1);
        if (!closed.IsFaulted) return null;
        try { await closed; }
        catch (ObjectDisposedException) { return dst.ToArray(); }
        return null;
      }
    }`,'Probe');
  assert.deepEqual(await instance.invoke('Run'),[1,2,3,1,2,3]);
});

test('canceled memory operations leave positions and buffers untouched and retain the token', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.IO;
    using System.Threading;
    using System.Threading.Tasks;
    class Probe {
      async Task<bool> Run() {
        using var source = new CancellationTokenSource();
        var token = source.Token;
        source.Cancel();
        var from = new MemoryStream(new byte[] {1,2,3});
        var to = new MemoryStream();
        var dest = new byte[2];
        var read = from.ReadAsync(dest,0,2,token);
        if (!read.IsCanceled || !to.WriteAsync(dest,token).IsCanceled ||
            !from.CopyToAsync(to,token).IsCanceled || !to.FlushAsync(token).IsCanceled) return false;
        try { await read; }
        catch (OperationCanceledException ex) {
          return ex.CancellationToken == token && from.Position == 0 && to.Length == 0 && dest[0] == 0;
        }
        return false;
      }
    }`,'Probe');
  assert.equal(await instance.invoke('Run'),true);
});

test('memory tasks reject token lookalikes and preserve execution limits', async () => {
  const instance = await new CSharpInterpreter({maxSteps:100}).createAsync(`
    using System.IO;
    using System.Threading;
    using System.Threading.Tasks;
    class Probe {
      Task Flush(object fake) => new MemoryStream().FlushAsync(fake);
      Task Write(byte[] data) => new MemoryStream().WriteAsync(data,0,data.Length);
    }`,'Probe');
  let touched = false;
  const fake = {get IsCancellationRequested() { touched=true; return false; }};
  assert.throws(()=>instance.invoke('Flush',fake),/Expected CancellationToken/);
  assert.equal(touched,false);
  assert.throws(()=>instance.invoke('Write',new Array(120).fill(1)),/limit/i);
});

test('memory operations remain awaitable without loading the optional task namespace', async () => {
  const {classes:{MemoryStream}} = memoryStream();
  const stream = MemoryStream([1,2,3]);
  const remaining = MemoryStream();
  const data = [0];
  assert.equal(await stream.ReadAsync(data),1);
  assert.deepEqual(data,[1]);
  await stream.CopyToAsync(remaining);
  assert.deepEqual(remaining.ToArray(),[2,3]);
  await stream.DisposeAsync();
  await assert.rejects(stream.ReadAsync(data),error=>error.value.Name === 'ObjectDisposedException');
  assert.throws(()=>remaining.WriteAsync(data,{}),/Expected CancellationToken/);
});

test('MemoryStream supports managed spans, seeking, truncation and zero-filled gaps', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.IO;
    class Probe {
      byte[] Run() {
        using var stream = new MemoryStream(4);
        Span<byte> data = stackalloc byte[3] { 1, 2, 3 };
        stream.Write(data);
        if (stream.Seek(-1,SeekOrigin.End) != 2 || stream.ReadByte() != 3 || stream.ReadByte() != -1) return null;
        stream.SetLength(1);
        stream.Position = 3;
        stream.WriteByte(9);
        if (stream.Length != 4 || stream.Position != 4 || stream.Capacity != 4) return null;
        stream.GetBuffer()[1] = 7;
        stream.Position = 1;
        if (stream.Read(data) != 3 || data[0] != 7 || data[2] != 9) return null;
        stream.Capacity = 8;
        return stream.ToArray();
      }
    }`, 'Probe');
  assert.deepEqual(instance.invoke('Run'),[1,7,0,9]);
});

test('MemoryStream fixed slices alias the caller buffer and enforce access rules', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.IO;
    class Probe {
      bool Run() {
        byte[] source = { 10,20,30,40 };
        var segment = new MemoryStream(source,1,2,true,true);
        if (segment.Seek(0,SeekOrigin.Begin) != 1 || segment.Position != 0) return false;
        segment.WriteByte(42);
        if (source[1] != 42 || segment.GetBuffer() != source) return false;
        int errors = 0;
        try { segment.SetLength(3); } catch (NotSupportedException) { errors++; }
        try { segment.Seek(-2,SeekOrigin.Current); } catch (IOException) { errors++; }
        var input = new MemoryStream(source,false);
        try { input.WriteByte(0); } catch (NotSupportedException) { errors++; }
        segment.Close();
        try { segment.ReadByte(); } catch (ObjectDisposedException) { errors++; }
        return errors == 4 && !segment.CanRead && !input.CanWrite && segment.ToArray()[0] == 42;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Run'),true);
});

test('WriteTo copies all bytes, CopyTo copies remaining bytes and advances the source', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.IO;
    class Probe {
      byte[] Run() {
        var input = new MemoryStream(new byte[] {1,2,3});
        var output = new MemoryStream();
        input.Position = 1;
        input.WriteTo(output);
        input.CopyTo(output);
        if (input.Position != 3 || !output.CanSeek) return null;
        return output.ToArray();
      }
    }`, 'Probe');
  assert.deepEqual(instance.invoke('Run'),[1,2,3,2,3]);
});

test('memory streams validate own data, preserve overlapping writes and reject foreign streams', () => {
  const context = {};
  const { classes:{MemoryStream} } = memoryStream(context);
  const bytes = [1,2,3,4];
  const stream = MemoryStream(bytes);
  assert.throws(()=>stream.GetBuffer(),error=>error.value.Name === 'UnauthorizedAccessException');
  stream.Position = 1;
  stream.Write(bytes,0,3);
  assert.deepEqual(bytes,[1,1,2,3]);
  assert.equal(getMemoryStream(stream,{}),undefined);
  assert.equal(getMemoryStream(stream,context).length,4);
  let touched = false;
  const buffer = Object.defineProperty([],0,{get(){ touched=true; },set(){ touched=true; }});
  stream.Position = 0;
  assert.throws(()=>stream.Write(buffer,0,1),/Expected a byte/);
  assert.throws(()=>stream.Read(buffer,0,1),/Expected writable/);
  assert.throws(()=>stream.CopyTo({Write(){touched=true;}}),/local MemoryStream/);
  assert.equal(touched,false);
  assert.throws(()=>MemoryStream(1048577),/size limit/);
  let remaining = 10;
  const limited = memoryStream({tick(){ if (--remaining < 0) throw new RangeError('budget'); }});
  assert.throws(()=>limited.classes.MemoryStream(100),/budget/);
});
