import test from 'node:test';
import assert from 'node:assert/strict';
import {filePaths,prepareWrites} from '../src/providers/paths.js';

const write = (path,data = new Uint8Array([1]))=>({kind:'write',path,data});

test('provider file paths capture explicit canonical files once in host order',()=>{
  const source = new Set(['/reports/Q1.csv','/reports/Überblick 2.txt','/.config','/data/📅.bin']);
  const paths = filePaths(source.values());
  assert.ok(Object.isFrozen(paths));
  assert.deepEqual(paths,[...source]);
  source.clear();
  assert.equal(paths.length,4);
  assert.deepEqual(filePaths([]),[]);
});

test('provider paths reject traversal, Windows aliases, reserved names and malformed Unicode',()=>{
  for (const path of [
    null,2,{},'', '/', '.', '/.', '/..', 'file', 'C:/file', '/C:/file', '/data/./file',
    '/data/../file','//host/share/file','/dir//file','/data/', '/file:stream', '/file::$DATA',
    '/dir\\file', '\\\\host\\share', '/\\\\?\\C:\\file', '/a?.txt','/b*','/x<y','/x>y','/a|b','/"file"',
    '/file.', '/file ', '/dir./file','/dir /file','/nul', '/AUX.txt','/prn  .log','/CoN/a',
    '/com1.bin','/LPT9','/lpt².dat','/CONOUT$', '/conin$.txt','/clock$', '/a\0b','/a\nb','/\x7f',
    '/x\ud800', '/\udc00', '/U\u0308.txt', '/'+ 'x'.repeat(256)
  ]) assert.throws(()=>filePaths([path]),TypeError,String(path));
  assert.throws(()=>filePaths('/file'),TypeError);
  assert.throws(()=>filePaths(['/'+'a/'.repeat(256)+'f']),RangeError);
  assert.throws(()=>filePaths(['/'+('a'.repeat(255)+'/').repeat(16)+'f']),RangeError);
});

test('provider aliases and file-directory conflicts fail in either order',()=>{
  for (const pair of [
    ['/a','/a'], ['/a','/A'], ['/Ä','/ä'], ['/é.txt','/e\u0301.txt'],
    ['/Straße','/STRASSE'], ['/file','/FiLe/data'], ['/foo','/foo/bar'],
    ['/Dir/a','/dir/b'], ['/dir/fiLe','/dir/FILE']
  ]) {
    assert.throws(()=>filePaths(pair),TypeError);
    assert.throws(()=>filePaths([...pair].reverse()),TypeError);
  }
});

test('prepareWrites allows only explicit, authorized writes and copies the visible byte range',()=>{
  const paths = filePaths(['/a','/b']);
  assert.deepEqual(prepareWrites(paths,false,[]),[]);
  for (const writable of [false,null,1,'true']) assert.throws(()=>prepareWrites(paths,writable,[write('/a')]),/read-only/);
  for (const kind of ['delete','mkdir','rmdir','rename'])
    assert.throws(()=>prepareWrites(paths,true,[write('/a'),{kind,path:'/b'}]),/only write/);
  for (const path of ['/a','/B','/c','b','/./b','/b/../b'])
    assert.throws(()=>prepareWrites(paths,true,[write('/a'),write(path)]),/path/);
  const data = new Uint8Array([1,2,3,4]);
  const changes = Object.freeze([Object.freeze(write('/b',data.subarray(1,3))),write('/a',new Uint8Array())]);
  const result = prepareWrites(paths,true,changes);
  data.fill(0);
  assert.deepEqual(result,[{path:'/b',data:new Uint8Array([2,3])},{path:'/a',data:new Uint8Array()}]);
});

test('provider changes reject accessors and spoofed arrays without using caller methods',()=>{
  const paths = filePaths(['/a']);
  let touched = false;
  const touch = ()=>{touched=true;};
  for (const key of ['path','kind','data']) {
    const change = Object.defineProperty(write('/a'),key,{get:touch});
    assert.throws(()=>prepareWrites(paths,true,[change]));
  }
  assert.throws(()=>prepareWrites(paths,true,Object.defineProperty([],0,{get:touch})));
  for (const data of [[],null,new Uint16Array(2),Object.create(Uint8Array.prototype),{[Symbol.toStringTag]:'Uint8Array'}])
    assert.throws(()=>prepareWrites(paths,true,[write('/a',data)]),TypeError);
  const data = new Uint8Array([42]);
  for (const key of ['length','byteLength','slice',Symbol.iterator]) Object.defineProperty(data,key,{get:touch});
  assert.deepEqual(prepareWrites(paths,true,[write('/a',data)])[0].data,new Uint8Array([42]));
  assert.equal(touched,false);
});

test('provider writes enforce per-file and aggregate byte limits before returning a batch',()=>{
  const limit = 1024*1024;
  const paths = filePaths(Array.from({length:17},(_,i)=>'/'+i));
  const full = new Uint8Array(limit);
  assert.throws(()=>prepareWrites(paths,true,[write('/0',new Uint8Array(limit+1))]),RangeError);
  const changes = paths.slice(0,16).map(path=>write(path,full));
  assert.equal(prepareWrites(paths,true,changes).length,16);
  assert.throws(()=>prepareWrites(paths,true,[...changes,write('/16')]),RangeError);
});
