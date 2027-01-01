import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadAssembly} from '../src/managed/index.js';

const fixture = Buffer.from(readFileSync(new URL('./fixtures/managed.b64',import.meta.url),'utf8'),'base64');
const calculator = 'Samples.Calculator';

// Match the original header and instruction bytes, independently of the
// loader's RVA and token resolution. Every test starts with its own image.
function mutate(anchor,offset,replacement) {
  const image = Buffer.from(fixture);
  const bytes = Buffer.from(anchor,'hex');
  const start = image.indexOf(bytes);
  assert.ok(start>=0,'missing fixture bytes: '+anchor);
  assert.equal(image.lastIndexOf(bytes),start,'ambiguous fixture bytes: '+anchor);
  const patch = Buffer.from(replacement,'hex');
  assert.ok(offset+patch.length<=bytes.length);
  image.set(patch,start+offset);
  return loadAssembly(image);
}

function rejected(assembly,name,parameter,error) {
  try {
    const bind = ()=>assembly.bind(calculator,name,[parameter]);
    assert.throws(bind,error);
    // A failed call graph must never leave a partially linked caller cached.
    assert.throws(bind,error);
    assert.equal(assembly.bind(calculator,'Add',['int','int'])(2,3),5);
  } finally { assembly.dispose(); }
}

test('binding Sum validates the StandAloneSig row and local types',()=>{
  const header = '133002001400000001000011';
  rejected(mutate(header,8,'ffffff11'),'Sum','int',/metadata row/i);
  // Four-byte LOCAL_SIG, count 2, int, int. Replace the second int by void.
  rejected(mutate('0407020808',4,'01'),'Sum','int',/signature type/i);
});

test('binding Label validates ldstr tokens on both branches before invocation',()=>{
  const label = '3e022d0672010000702a72070000702a';
  rejected(mutate(label,5,'01000006'),'Label','bool',/string token/i);
  rejected(mutate(label,11,'00000070'),'Label','bool',/string token/i);
  rejected(mutate(label,11,'ffffff70'),'Label','bool',/heap index/i);
});

test('binding call operands rejects missing, unsupported and wrong-table targets',()=>{
  const twice = '1e0228040000062a';
  rejected(mutate(twice,3,'ffffff06'),'Twice','int',/method token/i);
  // Add is a valid MethodDef, but the caller has only pushed one argument.
  rejected(mutate(twice,3,'01000006'),'Twice','int',/stack/i);
  // MethodDef 13 is ArrayLength(int[]), omitted by the scalar signature filter.
  rejected(mutate(twice,3,'0d000006'),'Twice','int',/method token/i);
  rejected(mutate(twice,3,'01000070'),'Twice','int',/MemberRef/i);
  rejected(mutate('1e02280c00000a2a',3,'ffffff0a'),'Root','double',/metadata row/i);
});

test('a private helper with an unsupported opcode blocks the public caller at bind time',()=>{
  // DoubleValue: ldarg.0, ldc.i4.2, mul, ret. Replace only mul with ldlen.
  const assembly = mutate('1202185a2a',3,'8e');
  assert.throws(()=>assembly.bind(calculator,'DoubleValue',['int']),/Unavailable/);
  rejected(assembly,'Twice','int',/Unsupported CIL opcode/i);
});
