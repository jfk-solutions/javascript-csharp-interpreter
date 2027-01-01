import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('virtual memory handles are opaque and revocable and cannot cross sessions',async t=>{
  const source = `using System.Runtime.InteropServices;
    class Probe {
      byte[] data = new byte[] {1,2,3,4};
      GCHandle pin;
      public object Pin() { pin=GCHandle.Alloc(data,GCHandleType.Pinned); return pin; }
      public object Address() => pin.AddrOfPinnedObject();
      public void Free(object handle) { ((GCHandle)handle).Free(); }
      public bool Live() => pin.IsAllocated;
      public int Read(object address) => Marshal.PtrToStructure<int>((IntPtr)address);
      public void Release(object address) => Marshal.FreeHGlobal((IntPtr)address);
      public void Large() { GCHandle.Alloc(large,GCHandleType.Pinned); }
      public void Invalid() { GCHandle.Alloc(new int[]{1,2},GCHandleType.Pinned); }
      public void Overrun() { Marshal.Copy(pin.AddrOfPinnedObject(),data,0,5); }
    }`;
  const engine = new CSharpInterpreter({globals:{large:Array(200000).fill(0)},maxSteps:300});
  const a = await engine.createAsync(source), b = await engine.createAsync(source);
  t.after(()=>{a.dispose();b.dispose();});
  const token = a.invoke('Pin'), ptr = a.invoke('Address');
  assert.equal(a.invoke('Read',ptr),0x04030201);
  assert.throws(()=>b.invoke('Read',ptr),/address/);
  assert.throws(()=>b.invoke('Free',token),/Unavailable|cast/);
  assert.throws(()=>a.invoke('Release',ptr),/owner/);
  assert.throws(()=>a.invoke('Overrun'),/length/);
  assert.throws(()=>a.invoke('Invalid'),/byte array/);
  assert.throws(()=>a.invoke('Large'),/Step limit/);
  assert.equal(a.invoke('Live'),true);
  a.invoke('Free',token);
  assert.equal(a.invoke('Live'),false);
  assert.throws(()=>a.invoke('Read',ptr),/address/);
  assert.throws(()=>a.invoke('Free',token),/address/);
});

test('fixed buffer dimensions inspect only constant expressions and never run calls',async t=>{
  let called = false;
  const instance = await new CSharpInterpreter({globals:{Length:()=>{ called = true; return 3; }}}).createAsync(`
    using System.Runtime.InteropServices;
    unsafe struct Buffer { public fixed byte Data[Length()]; }
    class Probe {
      int Size() => Marshal.SizeOf<Buffer>();
      int Instantiate() { Buffer b = default; return b.Data[0]; }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.throws(()=>instance.invoke('Size'),/fixed buffer size/);
  assert.throws(()=>instance.invoke('Instantiate'),/Invalid fixed buffer/);
  assert.equal(called,false);
});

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

test('Marshal preserves boxed Guid identity and byte order without treating strings as GUIDs', async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Runtime.InteropServices;
    class Probe {
      string RoundTrip(string text) {
        var id = Guid.Parse(text);
        object boxed = id;
        int size = Marshal.SizeOf(boxed);
        var ptr = Marshal.AllocHGlobal(size);
        try {
          Marshal.StructureToPtr(boxed,ptr,false);
          byte[] bytes = new byte[size];
          Marshal.Copy(ptr,bytes,0,size);
          var copy = Marshal.PtrToStructure<Guid>(ptr);
          return $"{Marshal.SizeOf(id)}/{size}/{Convert.ToHexString(bytes)}/{copy==id}";
        } finally { Marshal.FreeHGlobal(ptr); }
      }
      void StringSize(string text) { object boxed = text; Marshal.SizeOf(boxed); }
      void StringWrite(string text) {
        object boxed = text;
        var ptr = Marshal.AllocHGlobal(16);
        try { Marshal.StructureToPtr(boxed,ptr,false); }
        finally { Marshal.FreeHGlobal(ptr); }
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  const text = '00112233-4455-6677-8899-aabbccddeeff';
  assert.equal(instance.invoke('RoundTrip',text),'16/16/33221100554477668899AABBCCDDEEFF/True');
  for (const name of ['StringSize','StringWrite'])
    assert.throws(()=>instance.invoke(name,text),error=>error.value?.Name==='ArgumentException');
});

test('fixed bool and char buffers marshal their first field and explicit padding as in .NET 11', async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Runtime.InteropServices;
    [StructLayout(LayoutKind.Sequential, Pack=1)]
    unsafe struct Packed { public byte Prefix; public fixed bool Flags[3]; public fixed char Text[3]; public byte Tail; }
    unsafe struct Aligned { public byte Prefix; public fixed bool Flags[3]; public fixed char Text[3]; public byte Tail; }
    unsafe struct WideFlags { public fixed bool Flags[8]; }
    unsafe struct OneChar { public fixed char Text[1]; }
    [StructLayout(LayoutKind.Explicit)] unsafe struct Overlap {
      [FieldOffset(0)] public fixed char Text[3];
      [FieldOffset(5)] public byte Tail;
    }
    unsafe class Probe {
      int[] Sizes() => new int[] {
        Marshal.SizeOf<Packed>(),(int)Marshal.OffsetOf<Packed>("Flags"),(int)Marshal.OffsetOf<Packed>("Text"),
        (int)Marshal.OffsetOf<Packed>("Tail"),Marshal.SizeOf<Aligned>(),(int)Marshal.OffsetOf<Aligned>("Flags"),
        (int)Marshal.OffsetOf<Aligned>("Text"),(int)Marshal.OffsetOf<Aligned>("Tail"),
        Marshal.SizeOf<WideFlags>(),Marshal.SizeOf<OneChar>()
      };
      string RoundTrip() {
        var item = new Packed { Prefix=8,Tail=9 };
        item.Flags[0]=true; item.Flags[1]=false; item.Flags[2]=true;
        item.Text[0]='A'; item.Text[1]='B'; item.Text[2]='C';
        int size = Marshal.SizeOf<Packed>();
        var ptr = Marshal.AllocHGlobal(size);
        try {
          Marshal.StructureToPtr(item,ptr,false);
          byte[] bytes = new byte[size];
          Marshal.Copy(ptr,bytes,0,size);
          var copy = Marshal.PtrToStructure<Packed>(ptr);
          return $"{Convert.ToHexString(bytes)}/{copy.Flags[0]}/{copy.Flags[1]}/{copy.Flags[2]}/{(int)copy.Text[0]}/{(int)copy.Text[1]}/{(int)copy.Text[2]}";
        } finally { Marshal.FreeHGlobal(ptr); }
      }
      void Conflicting() {
        var ptr = Marshal.AllocHGlobal(Marshal.SizeOf<Overlap>());
        try { Marshal.StructureToPtr(new Overlap(),ptr,false); }
        finally { Marshal.FreeHGlobal(ptr); }
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Sizes'),[12,1,5,11,16,4,8,14,8,2]);
  assert.equal(instance.invoke('RoundTrip'),'080100000041000000000009/True/False/False/65/0/0');
  assert.throws(()=>instance.invoke('Conflicting'),/overlapping fields/);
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
