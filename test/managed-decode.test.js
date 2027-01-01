import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeIL} from '../src/managed/decode.js';
import {execute,verify} from '../src/cil/program.js';
import {opcodes} from '../src/cil/instructions.js';

const decode = (...bytes)=>decodeIL(Uint8Array.from(bytes));
const int = n=>[n&255,n>>>8&255,n>>>16&255,n>>>24];
const tick = ()=>{};

test('CIL fixed, short and wide slots normalize to unsigned indices',()=>{
  const result = decode(
    0x02,0x05,0x06,0x09,0x0a,0x0d,
    0x0e,255,0x10,128,0x11,254,0x13,255,
    0xfe,9,0x34,0x12,0xfe,11,0,1,0xfe,12,255,255,0xfe,14,0,128);
  assert.deepEqual(result.map(({op,arg})=>[op,arg]),[
    ['Ldarg',0],['Ldarg',3],['Ldloc',0],['Ldloc',3],['Stloc',0],['Stloc',3],
    ['Ldarg',255],['Starg',128],['Ldloc',254],['Stloc',255],
    ['Ldarg',0x1234],['Starg',256],['Ldloc',65535],['Stloc',32768]
  ]);
});

test('CIL literals preserve signedness, Int64 precision and IEEE double values on offset slices',()=>{
  const bytes = Uint8Array.of(0xff,0x15,0x16,0x1e,0x1f,128,0x20,...int(-2147483648),
    0x21,...int(-2),...int(-1),0x21,...int(0),...int(0x80000000),
    0x21,...int(-1),...int(0x7fffffff),0x23,...int(0),...int(0x3ff80000),
    0x23,...int(0),...int(0x80000000),0x23,...int(0),...int(0x7ff80000),0xff);
  const items = decodeIL(bytes.subarray(1,-1));
  assert.deepEqual(items.map(i=>i.arg),[-1,0,8,-128,-2147483648,-2,-9223372036854775808n,
    9223372036854775807n,1.5,-0,NaN]);
  assert.deepEqual(items.map(i=>i.op),[
    ...Array(5).fill('Ldc_I4'),...Array(3).fill('Ldc_I8'),...Array(3).fill('Ldc_R8')
  ]);
});

test('CIL strings and methods retain raw unsigned metadata tokens',()=>{
  assert.deepEqual(decode(0x72,...int(0x70000012),0x28,...int(0x06000123),0x28,...int(0xff123456),0x2a),[
    {op:'Ldstr',arg:0x70000012},{op:'Call',arg:0x06000123},{op:'Call',arg:0xff123456},{op:'Ret',arg:undefined}
  ]);
});

test('CIL short and long branches map signed byte displacements to instruction indices',()=>{
  const names = ['Br','Brfalse','Brtrue','Beq','Bge','Bgt','Ble','Blt',
    'Bne_Un','Bge_Un','Bgt_Un','Ble_Un','Blt_Un'];
  for (const [i,op] of names.entries()) {
    const code = decode(0x2b+i,5,0x38+i,...int(-7),0x2a);
    assert.deepEqual(code[0],{op,arg:2});
    assert.deepEqual(code[1],{op,arg:0});
  }
  assert.deepEqual(decode(0x2b,254),[{op:'Br',arg:0}]);
});

test('CIL switch offsets share the end of the table and execute via the shared verifier',()=>{
  assert.deepEqual(decode(0,0x45,...int(2),...int(-14),...int(0),0x2a)[1],{op:'Switch',arg:[0,2]});
  assert.deepEqual(decode(0x45,...int(0),0x2a)[0],{op:'Switch',arg:[]});
  const body = decode(2,0x45,...int(2),...int(3),...int(6),0x1f,255,0x2a,0x1f,11,0x2a,0x1f,22,0x2a);
  const program = verify(body,['int'],[],'int',tick);
  assert.deepEqual([-1,0,1,2].map(n=>execute(program,[n],[],tick)),[-1,11,22,-1]);
});

test('CIL covers the shared instruction set except Callvirt',()=>{
  const supported = new Set(opcodes.filter(x=>x!=='Callvirt').map(x=>x.replace(/_(S|M1|[0-8])$/,'')));
  const decoded = new Set();
  for (const prefix of [[],[0xfe]]) for (let op=0;op<256;op++) {
    try {
      decoded.add(decode(...prefix,op,...Array(9).fill(0))[0].op);
    } catch (error) {
      assert.match(error.message,/Unsupported CIL opcode/);
    }
  }
  assert.deepEqual(decoded,supported);
  const bytes = [0x58,0x5c,0x5e,0x64,0x69,0x6a,0x6c,0x6d,0x6e,0x76,
    0xd6,0xd7,0xd8,0xd9,0xda,0xdb,0xfe,1,0xfe,2,0xfe,3,0xfe,4,0xfe,5];
  assert.deepEqual(decode(...bytes).map(i=>i.op),[
    'Add','Div_Un','Rem_Un','Shr_Un','Conv_I4','Conv_I8','Conv_R8','Conv_U4','Conv_U8','Conv_R_Un',
    'Add_Ovf','Add_Ovf_Un','Mul_Ovf','Mul_Ovf_Un','Sub_Ovf','Sub_Ovf_Un','Ceq','Cgt','Cgt_Un','Clt','Clt_Un'
  ]);
});

test('CIL rejects truncated operands, unsupported opcodes and invalid entry points',()=>{
  assert.throws(()=>decodeIL([0x2a]),TypeError);
  assert.throws(()=>decode(),/Empty CIL/);
  for (const bytes of [[0xfe],[0xfe,9,1],[0x11],[0x1f],[0x20,1,2,3],[0x21,...int(0)],
    [0x23,...int(0)],[0x28,1],[0x72,1],[0x2b],[0x38,1],[0x45,1],[0x45,...int(2),...int(0)]])
    assert.throws(()=>decode(...bytes),/Truncated CIL/);
  for (const bytes of [[0x6f,...int(0x06000001)],[0x22,...int(0)],[0xfe,0x13],[0xff],[0x29]])
    assert.throws(()=>decode(...bytes),/Unsupported CIL opcode/);
  for (const bytes of [
    [0x2b,253,0x2a], [0x2b,0], [0x2b,1,0xfe,1,0x2a], [0x2a,0x38,...int(0x7fffffff)],
    [0x20,...int(2),0x38,...int(-9),0x2a], [0x45,...int(1),...int(-1),0x2a]
  ]) assert.throws(()=>decode(...bytes),/Invalid CIL branch target/);
});

test('CIL bounds instructions and cumulative switch targets before allocation',()=>{
  assert.equal(decodeIL(new Uint8Array(8192)).length,8192);
  assert.throws(()=>decodeIL(new Uint8Array(8193)),/instruction limit/);
  assert.throws(()=>decode(0x45,...int(-1)),/switch target limit/);
  const table = new Uint8Array(5+4*8192+1);
  table.set([0x45,...int(8192)]);
  table[table.length-1] = 0x2a;
  assert.equal(decodeIL(table)[0].arg.length,8192);
  const two = new Uint8Array(table.length+4);
  two.set(table);
  two.set([0x45,...int(1)],table.length-1);
  assert.throws(()=>decodeIL(two),/switch target limit/);
});
