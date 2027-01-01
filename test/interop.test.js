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

test('Marshal.SizeOf uses the aligned unmanaged stride for nested and packed inline arrays', async t => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Runtime.CompilerServices;
    using System.Runtime.InteropServices;
    using Buffer = System.Runtime.CompilerServices.InlineArrayAttribute;
    [Buffer(Words.Count * 2)] struct Words { public const int Count = 2; short item; }
    [InlineArray(Words.Count + 1)] struct Ints { int item; }
    [InlineArray(5)] struct Rows { Ints row; }
    [InlineArray(3)] struct Flags { bool item; }
    [InlineArrayAttribute(3)] struct Letters { char item; }
    [StructLayout(LayoutKind.Sequential,Size=5)] struct Odd { int item; }
    [InlineArray(3)] struct Normal { Odd item; }
    [InlineArray(3), StructLayout(LayoutKind.Sequential, Pack=1)] struct Packed { Odd item; }
    struct Wrapper { byte before; Packed values; byte after; }
    class Probe {
      int[] Sizes() => new int[] { Marshal.SizeOf<Words>(), Marshal.SizeOf<Ints>(),
        Marshal.SizeOf(typeof(Rows)), Marshal.SizeOf<Flags>(), Marshal.SizeOf<Letters>(),
        Marshal.SizeOf<Normal>(), Marshal.SizeOf<Packed>(), Marshal.SizeOf<Wrapper>() };
      int Value() => Marshal.SizeOf(new Ints());
    }
  `,'Probe');
  t.after(()=>script.dispose());
  assert.deepEqual(script.invoke('Sizes'),[8,12,60,12,3,24,15,17]);
  assert.equal(script.invoke('Value'),12);
});

test('Marshal.SizeOf rejects invalid inline array layouts without evaluating lengths or initializers',async t=>{
  let calls = 0;
  const script = await new CSharpInterpreter({globals:{Touch:()=>{ calls++; return 3; }}}).createAsync(`
    using System.Runtime.CompilerServices;
    using System.Runtime.InteropServices;
    [InlineArray(1 << 4)] struct Safe { int item; static int s = Touch(); int Prop => Touch(); }
    [InlineArray(Touch())] struct Dynamic { int item; }
    [InlineArray(0)] struct Empty { int item; }
    [InlineArray(2)] struct Extra { int item; int other; }
    [InlineArray(2)] struct Property { public int Item {get;set;} }
    [InlineArray(2), StructLayout(LayoutKind.Sequential,Size=10)] struct Sized { int item; }
    [InlineArray(100000)] struct Large { int item; }
    [InlineArray(100000)] struct Excess { Large item; }
    class Probe {
      int Good() => Marshal.SizeOf<Safe>();
      int BadLength() => Marshal.SizeOf<Dynamic>();
      int Zero() => Marshal.SizeOf<Empty>();
      int Fields() => Marshal.SizeOf<Extra>();
      int Auto() => Marshal.SizeOf<Property>();
      int ExplicitSize() => Marshal.SizeOf<Sized>();
      int Overflow() => Marshal.SizeOf<Excess>();
    }
  `,'Probe');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Good'),64);
  for (const name of ['BadLength','Zero','Fields','Auto','ExplicitSize','Overflow'])
    assert.throws(()=>script.invoke(name),error=>error.value?.Name === 'ArgumentException',name);
  assert.equal(calls,0);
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
    [StructLayout(LayoutKind.Explicit)] struct Explicit { public int N; }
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

test('explicit offsets reject dynamic attributes and untrusted descriptors without evaluating them', async t=>{
  let touched=0;
  const fake={get FullName(){ touched++; },ToString(){ touched++; }};
  const app=await new CSharpInterpreter({globals:{fake,Touch:()=>++touched}}).createAsync(`
    using System.Runtime.InteropServices;
    [StructLayout(LayoutKind.Explicit)] struct A { [FieldOffset(Touch())] public int Id; }
    [StructLayout(LayoutKind.Explicit)] struct B { [FieldOffset(2147483647)] public int Id; }
    [StructLayout(LayoutKind.Explicit)] struct C { [FieldOffset(0),FieldOffset(1)] public int Id; }
    struct D { [FieldOffset(1)] public int Id; }
    struct E { public int Id; public static int Other = Touch(); public int Value => Touch(); }
    class Probe {
      void Dynamic() => Marshal.OffsetOf<A>("Id");
      void Huge() => Marshal.SizeOf<B>();
      void Duplicate() => Marshal.SizeOf<C>();
      void Sequential() => Marshal.SizeOf<D>();
      void Static() => Marshal.OffsetOf<E>("Other");
      void Computed() => Marshal.OffsetOf<E>("Value");
      void Forged() => Marshal.OffsetOf(fake,"Id");
      void Name() => Marshal.OffsetOf<E>(fake);
    }`,'Probe');
  t.after(()=>app.dispose());
  for (const name of ['Dynamic','Huge','Duplicate','Sequential','Static','Computed','Forged','Name'])
    assert.throws(()=>app.invoke(name),error=>error.value?.Name==='ArgumentException',name);
  assert.equal(touched,0);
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
