import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = `
  using System.Runtime.InteropServices;
  [StructLayout(LayoutKind.Sequential, Pack = 1)]
  struct Packet {
    public byte Tag;
    public uint Sequence;
    public short Code;
    public static long Counter;
  }
  struct Header {
    public byte First;
    public uint Payload;
    public byte Last;
  }
  [StructLayout(LayoutKind.Sequential, Pack = 2)]
  struct Record {
    public byte Lead;
    public Header Data;
    public Packet Details;
  }
  [StructLayout(LayoutKind.Sequential, Pack = 4, Size = 24)]
  struct Padded { public int Value; }
  class Probe {
    public int[] Packets() {
      var packet = new Packet();
      object boxed = packet;
      return new int[] { Marshal.SizeOf<Packet>(), Marshal.SizeOf(packet),
        Marshal.SizeOf<Packet>(packet), Marshal.SizeOf(boxed), Marshal.SizeOf(typeof(Packet)),
        Marshal.SizeOf<Header>(), Marshal.SizeOf<Record>(), Marshal.SizeOf<Padded>() };
    }
    public int[] Primitives() {
      ushort v = 2;
      return new int[] { Marshal.SizeOf<byte>(), Marshal.SizeOf(v), Marshal.SizeOf(typeof(System.Int32)),
        Marshal.SizeOf<double>(), Marshal.SizeOf(7L), Marshal.SizeOf(0.1m),
        Marshal.SizeOf<bool>(), Marshal.SizeOf<char>(), Marshal.SizeOf(typeof(System.Guid)) };
    }
  }`;

test('Marshal.SizeOf calculates sequential layout from declarations, boxed structs and type descriptors', async () => {
  const script = await new CSharpInterpreter().createAsync(source, 'Probe');
  assert.deepEqual(script.invoke('Packets'), [7,7,7,7,7,12,22,24]);
  assert.deepEqual(script.invoke('Primitives'), [1,2,4,8,8,16,4,1,16]);
});

test('Marshal.SizeOf never runs initializers, getters or attribute argument expressions', async () => {
  let calls = 0;
  const engine = new CSharpInterpreter({globals: {Touch: () => { calls++; return 1; }}});
  const script = await engine.createAsync(`
    using System.Runtime.InteropServices;
    enum Tag : byte { A, B }
    struct Safe {
      public static int Init = Touch();
      public Tag Code;
      public short Id;
      public int Computed => Touch();
    }
    [StructLayout(LayoutKind.Sequential, Pack = Touch())]
    struct Unsafe { public byte Code; }
    class Probe {
      int Good() => Marshal.SizeOf(typeof(Safe));
      int Bad() => Marshal.SizeOf<Unsafe>();
    }`, 'Probe');
  assert.equal(script.invoke('Good'), 4);
  assert.throws(() => script.invoke('Bad'), /literal Pack/);
  assert.equal(calls, 0);
});

test('Marshal.SizeOf rejects unsupported layouts, recursion, oversized layouts and forged metadata', async () => {
  const fake = { get FullName() { throw new Error('Host getter ran'); } };
  const script = await new CSharpInterpreter({globals: {Fake:fake}}).createAsync(`
    using System.Runtime.InteropServices;
    [StructLayout(LayoutKind.Explicit)] struct Explicit { [FieldOffset(0)] public int N; }
    [StructLayout(LayoutKind.Sequential, Pack=3)] struct Odd { public int N; }
    [StructLayout(LayoutKind.Sequential, Size=2147483647)] struct Big { }
    struct TooBig { public Big First; public Big Second; }
    struct Ref { public string Id; }
    struct Recursive { public Recursive Child; }
    class Probe {
      int Fields() => Marshal.SizeOf<Explicit>();
      int Pack() => Marshal.SizeOf<Odd>();
      int Oversized() => Marshal.SizeOf<TooBig>();
      int Managed() => Marshal.SizeOf<Ref>();
      int Cycle() => Marshal.SizeOf<Recursive>();
      int Host() => Marshal.SizeOf(Fake);
      int Handle() => Marshal.SizeOf<System.IntPtr>();
      int Pointer() => Marshal.ReadInt32(0);
    }`, 'Probe');
  for (const name of ['Fields','Pack','Oversized','Managed','Cycle','Host','Handle'])
    assert.throws(() => script.invoke(name), error => error.value?.Name === 'ArgumentException', name);
  assert.throws(() => script.invoke('Pointer'), /Unavailable/);
});

test('Layout traversal shares the interpreter budget and caps nesting', async () => {
  const members = Array.from({length:80}, (_,i) => 'public byte Code'+i+';').join(' ');
  const declarations = Array.from({length:66}, (_,i) =>
    'struct S'+i+' { public '+(i === 0 ? 'byte' : 'S'+(i-1))+' Value; }').join(' ');
  const script = await new CSharpInterpreter({maxSteps:48}).createAsync(`
    using System.Runtime.InteropServices;
    struct Wide { ${members} }
    class Probe {
      int Size() => Marshal.SizeOf<Wide>();
      int Safe() => Marshal.SizeOf<int>();
    }`, 'Probe');
  assert.throws(() => script.invoke('Size'), /Step limit/);
  assert.equal(script.invoke('Safe'), 4);
  const deep = await new CSharpInterpreter().createAsync(`
    using System.Runtime.InteropServices;
    ${declarations}
    class Probe { int Size() => Marshal.SizeOf<S65>(); }
    `, 'Probe');
  assert.throws(() => deep.invoke('Size'), /nesting limit/);
});
