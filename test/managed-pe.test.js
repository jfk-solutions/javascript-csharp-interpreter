import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readPE} from '../src/managed/pe.js';

test('the compiled managed fixture exposes the standard CLI heaps without loading native code',()=>{
  const image = Buffer.from(readFileSync(new URL('./fixtures/managed.b64',import.meta.url),'utf8'),'base64');
  const {streams} = readPE(image);
  for (const name of ['#~','#Strings','#Blob','#GUID','#US'])
    assert.ok(streams.get(name) instanceof Uint8Array,name);
  assert.match(new TextDecoder().decode(streams.get('#Strings')),/\0ManagedFixture\0/);
});

// Minimal PE container with an empty metadata table and one string. The
// virtual tail and final file overlay must never be readable through an RVA.
function fixture(plus=false) {
  const image = Buffer.alloc(1040);
  const pe=0x80, opt=pe+24, dirs=opt+(plus ? 112 : 96);
  const table=dirs+16*8, cli=512, md=cli+80;
  const u16 = (i,v)=>image.writeUInt16LE(v,i);
  const u32 = (i,v)=>image.writeUInt32LE(v,i);
  u16(0,0x5a4d); u32(60,pe); u32(pe,0x4550);
  u16(pe+4,plus ? 0x8664 : 0x14c); u16(pe+6,1);
  u16(pe+20,table-opt); u16(pe+22,0x2002);
  u16(opt,plus ? 0x20b : 0x10b);
  u32(opt+32,4096); u32(opt+36,512);
  u32(opt+56,8192); u32(opt+60,512);
  u32(dirs-4,16); u32(dirs+112,4096); u32(dirs+116,72);
  image.write('.text',table); u32(table+8,768); u32(table+12,4096);
  u32(table+16,512); u32(table+20,512);
  u32(cli,72); u16(cli+4,2); u16(cli+6,5);
  u32(cli+8,4096+md-cli); u32(cli+12,88); u32(cli+16,1);
  u32(md,0x424a5342); u16(md+4,1); u16(md+6,1);
  u32(md+12,4); image.write('v4',md+16); u16(md+22,2);
  u32(md+24,56); u32(md+28,24); image.write('#~',md+32);
  u32(md+36,80); u32(md+40,8); image.write('#Strings',md+44);
  image.write('sample',md+81);
  image[1023] = 77;
  return {image,pe,opt,dirs,table,cli,md,u16,u32};
}

test('managed PE32 and PE32+ expose metadata streams and only raw-backed section data',()=>{
  for (const plus of [false,true]) {
    const {image}=fixture(plus);
    const input=Buffer.concat([Buffer.alloc(7),image]).subarray(7);
    const {streams,section}=readPE(input);
    input.fill(0);
    assert.deepEqual([...streams.keys()],['#~','#Strings']);
    assert.equal(streams.get('#~').length,24);
    assert.equal(new TextDecoder().decode(streams.get('#Strings')),'\0sample\0');
    assert.equal(section(4096).length,512);
    assert.deepEqual(section(4607),Uint8Array.of(77));
    for (const rva of [0,1,4095,4096.5,4608,4864,-1,0x100000000,'4096'])
      assert.throws(()=>section(rva),/RVA/);
  }
});

test('malformed PE headers and native or mixed-mode images are rejected before metadata parsing',()=>{
  const {image}=fixture();
  for (const length of [0,63,128,152,352,512,584,600,1023])
    assert.throws(()=>readPE(image.subarray(0,length)),SyntaxError);
  assert.throws(()=>readPE(new Uint16Array(100)),TypeError);
  for (const change of [
    ({u16})=>u16(0,0), ({u32})=>u32(60,0xffffffff),
    ({u32,pe})=>u32(pe,0), ({u16,pe})=>u16(pe+6,97),
    ({u16,opt})=>u16(opt,0x107), ({u16,pe})=>u16(pe+20,40),
    ({u32,dirs})=>u32(dirs-4,14), ({u32,dirs})=>u32(dirs+112,0),
    ({u32,dirs})=>u32(dirs+116,71), ({u32,dirs})=>u32(dirs+116,513),
    ({u32,table})=>u32(table+20,128), ({u32,table})=>u32(table+12,0xfffffff0),
    ({u32,cli})=>u32(cli,32), ({u32,cli})=>u32(cli+16,0),
    ({u32,cli})=>u32(cli+16,0x11), ({u32,cli})=>u32(cli+64,0x1100),
    ({u32,cli})=>u32(cli+48,0x1110), ({u32,cli})=>u32(cli+8,4608),
    ({u32,cli})=>u32(cli+12,0xffffffff), ({u32,cli})=>u32(cli+24,0x1234)
  ]) {
    const changed = fixture();
    change(changed);
    assert.throws(()=>readPE(changed.image),SyntaxError,String(change));
  }
});

test('managed metadata rejects overlapping, duplicate, unterminated and out-of-bounds streams',()=>{
  for (const change of [
    ({u32,md})=>u32(md,0), ({u32,md})=>u32(md+12,0xffffffff),
    ({u16,md})=>u16(md+22,0xffff), ({u32,md})=>u32(md+24,52),
    ({u32,md})=>u32(md+36,76), ({u32,md})=>u32(md+40,9),
    ({image,md})=>image.write('#~\0',md+44),
    ({image,md})=>image.fill(65,md+44,md+76),
    ({image,md})=>image.write('#x',md+32)
  ]) {
    const changed = fixture(true);
    change(changed);
    assert.throws(()=>readPE(changed.image),SyntaxError,String(change));
  }
});
