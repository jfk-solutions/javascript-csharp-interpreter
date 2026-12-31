import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const svg = '<svg><path transform="abc"/></svg>';

test('XDocument.Load and XElement.Load read only mounted paths including aliases without importing IO',async t=>{
  const instance = await new CSharpInterpreter({
    virtualFiles:[['/dir/a.svg',svg]],virtualPathAliases:{'%DATA%':'/dir'}
  }).createAsync(`
    using System.Xml.Linq;
    using System.Linq;
    class App {
      string Transform() => XDocument.Load("/dir/a.svg").Descendants()
        .FirstOrDefault(x=>x.Name.LocalName=="path").Attribute("transform").Value;
      string Root(string path) {
        var root = XElement.Load(path);
        if (!(root is XElement)) return "untyped";
        return root.Name.LocalName + "/" + root.Element("path").Attribute("transform").Value;
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Transform'),'abc');
  assert.equal(instance.invoke('Root','%DATA%\\a.svg'),'svg/abc');
  assert.throws(()=>instance.invoke('Root','/other/a.svg'),/not found/i);
  assert.throws(()=>instance.invoke('Root','https://invalid.example/file'),/not found/i);
});

test('XML loads observe only explicit session writes in either namespace order',async t=>{
  for (const order of [['Xml.Linq','IO'],['IO','Xml.Linq']]) {
    const instance = await new CSharpInterpreter({
      virtualFiles:[['/dir/a.svg',svg]], virtualWritable:true,virtualWorkingDirectory:'/dir'
    }).createAsync(`
      using System.${order[0]};
      using System.${order[1]};
      class App {
        string Run() {
          var original = XDocument.Load("a.svg");
          original.Root.Element("path").Attribute("transform").SetValue("a&b");
          string before = XElement.Load("a.svg").Element("path").Attribute("transform").Value;
          File.WriteAllText("a.svg",original.ToString());
          var current = XElement.Load("a.svg");
          return before + "/" + current.Element("path").Attribute("transform").Value;
        }
      }`);
    t.after(()=>instance.dispose());
    assert.equal(instance.invoke('Run'),'abc/a&b');
  }
});

test('XML loading rejects unmounted files, host coercion and external entities',async t=>{
  const source = `using System.Xml.Linq;
    class App { object Run(string path) => XDocument.Load(path); }`;
  const absent = await new CSharpInterpreter().createAsync(source);
  const mounted = await new CSharpInterpreter({virtualFiles:[
    ['/invalid.xml','<!DOCTYPE x [<!ENTITY ext SYSTEM "file:///unmounted">]><x>&ext;</x>'],
    ['/unknown.xml'],['/short.xml','<x>']
  ]}).createAsync(source);
  t.after(()=>absent.dispose());
  t.after(()=>mounted.dispose());
  assert.throws(()=>absent.invoke('Run','/invalid.xml'),/requires mounted virtual files/i);
  assert.throws(()=>mounted.invoke('Run','/invalid.xml'),/invalid XML/i);
  assert.throws(()=>mounted.invoke('Run','/short.xml'),/invalid XML/i);
  assert.throws(()=>mounted.invoke('Run','/unknown.xml'),/not provided/i);
  let touched = false;
  assert.throws(()=>mounted.invoke('Run',{toString(){touched=true;return '/invalid.xml';}}));
  assert.equal(touched,false);
});

test('parsed element values concatenate nested text and serialize only their edited markup',async t=>{
  const instance = await new CSharpInterpreter({virtualFiles:[
    ['/doc.xml','<?xml version="1.0"?><root>A<e a="old">b&amp;<x>c</x><![CDATA[d]]></e>z</root>']
  ]}).createAsync(`
    using System.Xml.Linq;
    class App {
      string Run() {
        var root = XElement.Load("/doc.xml");
        var child = root.Element("e");
        child.Attribute("a").SetValue("<");
        return root.Value + "/" + child.Value + "/" + child.ToString();
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'Ab&cdz/b&cd/<e a="&lt;">b&amp;<x>c</x><![CDATA[d]]></e>');
});
