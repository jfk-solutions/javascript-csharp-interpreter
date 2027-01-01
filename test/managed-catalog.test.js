import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../src/managed/catalog.js';

function metadata(rows,strings={}) {
  const names = ['','Math','Sample','Add','Hidden','<Module>','.cctor','Field','System','ValueType','Other'];
  return {
    tables:{
      count:id=>rows[id]?.length ?? 0,
      row(id,rid) {
        assert.ok(rows[id]?.[rid-1],'invalid row '+id+':'+rid);
        return rows[id][rid-1];
      }
    },
    heaps:{string:id=>strings[id] ?? names[id]}
  };
}
const type = (first,flags=1,name=1,namespace=2,base=0)=>[flags,name,namespace,base,1,first];
const method = (flags=0x96,impl=0,name=3,rva=0x100,sig=7)=>[rva,impl,flags,name,sig,1];

test('catalog retains overloads and static helper methods with exact visibility, RID and blob index',()=>{
  const rows = {
    2:[type(1,0,5,0),type(1,0x100181),type(4,0,10,0)],
    6:[method(),method(0x91,8,4,0x210,8),method(0x96,0x100,3,0x320,30),method()]
  };
  assert.deepEqual(catalog(metadata(rows)),[
    {type:'Sample.Math',name:'Add',rid:1,rva:0x100,public:true,signature:7},
    {type:'Sample.Math',name:'Hidden',rid:2,rva:0x210,public:false,signature:8},
    {type:'Sample.Math',name:'Add',rid:3,rva:0x320,public:true,signature:30},
    {type:'Other',name:'Add',rid:4,rva:0x100,public:false,signature:7}
  ]);
});

test('catalog omits generic owners and methods, module methods, nested types, interfaces and structs',()=>{
  const rows = {
    1:[[0,9,8]],
    2:[type(1,0,5),type(2),type(3,2),type(4,0x21),type(5,1,1,2,5),
      type(6),type(7),type(8,1,10)],
    6:Array.from({length:8},()=>method()),
    41:[[6,2]],
    42:[[0,0,2*2,1],[0,0,7*2+1,1]]
  };
  assert.deepEqual(catalog(metadata(rows)).map(m=>m.rid),[8]);
});

test('catalog rejects an entire assembly when a module initializer precedes ordinary types',()=>{
  const rows = {
    2:[type(1,0,5,0),type(3)],
    6:[method(),method(0x1891,0,6),method()]
  };
  assert.throws(()=>catalog(metadata(rows)),/module initializer/);
  rows[6][1] = method();
  assert.deepEqual(catalog(metadata(rows)).map(m=>m.rid),[3]);
});

test('catalog removes methods before and after a type initializer and excludes unmanaged bodies',()=>{
  const rows = {
    2:[type(1),type(4,1,10)],
    6:[method(),method(0x1891,0,6),method(),method(6),method(0x2096),method(0x496),
      method(0x96,1),method(0x96,3),method(0x96,4),method(0x96,0x1000),method(0x96,0,3,0),
      method(),method()],
    28:[[0,12*2+1,3,1]]
  };
  assert.deepEqual(catalog(metadata(rows)).map(m=>m.rid),[13]);
});

test('catalog rejects invalid ownership ranges, redirects, names and unbounded table counts',()=>{
  for (const extra of [
    {2:[]},{2:[type(0)]},{2:[type(2)]},{2:[type(1),type(3)]},{2:[type(1),type(2),type(1)]},
    {5:[[1]]},{41:[[2,1]]},{42:[[0,0,5,1]]},{28:[[0,5,1,1]]},
    {6:[method(0x96,0,3,1,0)]},{6:{length:100001}}
  ]) assert.throws(()=>catalog(metadata({2:[type(1)],6:[method()],...extra})),/managed/);
  for (const name of ['', 'a\0b', 'x'.repeat(4097)])
    assert.throws(()=>catalog(metadata({2:[type(1)],6:[method()]},{3:name})),/name/);
  const rows = {2:[type(1)],6:Array(1025).fill(method())};
  assert.throws(()=>catalog(metadata(rows,{3:'x'.repeat(4096)})),/name/);
});
