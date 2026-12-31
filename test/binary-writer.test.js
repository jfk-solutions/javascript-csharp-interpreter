import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

async function write(t,body,globals={}) {
  const instance = await new CSharpInterpreter({globals}).createAsync(`
    using System.IO;
    using System.Text;
    class App {
      byte[] Run() {
        using var buffer = new MemoryStream();
        using var w = new BinaryWriter(buffer,Encoding.UTF8,true);
        ${body}
        w.Close();
        return buffer.ToArray();
      }
    }`,'App');
  t.after(()=>instance.dispose());
  return instance.invoke('Run');
}

test('BinaryWriter preserves integer overload widths, floats and decimal scale',async t=>{
  assert.deepEqual(await write(t,`
    w.Write((byte)255); w.Write((sbyte)-2); w.Write((ushort)0x1234);
    w.Write(0x12345678U); w.Write(-1L); w.Write(1.0f); w.Write(-1.25M);
  `),[255,254,52,18,120,86,52,18, ...Array(8).fill(255),0,0,128,63,
      125,...Array(13).fill(0),2,128]);
});

test('BinaryWriter prefixes strings with byte counts and leaves characters and slices unframed',async t=>{
  assert.deepEqual(await write(t,`
    w.Write('A'); w.Write("é"); w.Write(true);
    w.Write(new byte[] {1,2,3},1,2);
    w.Write(new char[] {'x','y'},1,1);
    w.Write7BitEncodedInt(128);
  `),[65,2,195,169,1,2,3,121,128,1]);
});

test('BinaryWriter uses only local streams and registered encodings',async t=>{
  let called = false;
  const fake = {get CanWrite(){called = true;},get GetBytes(){called = true;}};
  await assert.rejects(write(t,'new BinaryWriter(fake);',{fake}),/local MemoryStream/);
  await assert.rejects(write(t,'new BinaryWriter(buffer,fake);',{fake}),/Expected encoding/);
  assert.equal(called,false);
});

test('mixed binary records preserve signed 64-bit prefixes and exact decimal bits',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.IO;
    using System.Text;
    class Packet {
      public string Run() {
        using var buffer = new MemoryStream();
        using (var writer = new BinaryWriter(buffer, Encoding.UTF8, true)) {
          writer.Write7BitEncodedInt64(-9223372036854775808L);
          writer.Write("東京");
          writer.Write(-792281625142643375935439503.35m);
        }
        buffer.Position = 0;
        using var reader = new BinaryReader(buffer);
        return $"{reader.Read7BitEncodedInt64()} {reader.ReadString()} {reader.ReadDecimal()}";
      }
    }`,'Packet');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'-9223372036854775808 東京 -792281625142643375935439503.35');
});
