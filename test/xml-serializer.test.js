import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

async function fixture(t,types,methods,options) {
  const instance = await new CSharpInterpreter(options).createAsync(`
    using System;
    using System.IO;
    using System.Xml.Serialization;
    using System.Collections.Generic;
    ${types}
    class Example { ${methods} }
  `,'Example');
  t.after(()=>instance.dispose());
  return instance;
}

test('XML serializer writes annotated public script members and repeated list elements in memory',async t=>{
  const instance = await fixture(t,`
    [XmlRoot("board")]
    class Board {
      [XmlAttribute("xmlns")] public string Namespace { get; set; } = "urn:fixture";
      [XmlAttribute("data-id")] public string Id { get; set; }
      [XmlElement("label")] public List<Caption> Captions { get; set; } = new();
      [XmlIgnore] public string Secret = "hidden";
      private int Code = 33;
      public static string Skip = "hidden";
    }
    class Caption {
      [XmlAttribute("x")] public int Left;
      [XmlText] public string Title { get; set; }
    }
  `,`
    string Render(string id) {
      var board = new Board { Id = id };
      board.Captions.Add(new Caption { Left = 7, Title = "a & b" });
      board.Captions.Add(new Caption { Left = 11, Title = "<item>" });
      var serializer = new XmlSerializer(typeof(Board));
      using var output = new StringWriter();
      serializer.Serialize(output,board);
      return output.ToString();
    }
  `);
  assert.equal(instance.invoke('Render','"<&'),'<?xml version="1.0" encoding="utf-16"?>\n'+
    '<board xmlns="urn:fixture" data-id="&quot;&lt;&amp;">\n'+
    '  <label x="7">a &amp; b</label>\n  <label x="11">&lt;item&gt;</label>\n</board>');
});

test('XML serializer handles nested DTOs, repeated scalar arrays and invalid names',async t=>{
  const instance = await fixture(t,`
    class Packet {
      public Header Header;
      [XmlElementAttribute("sample")] public int[] Samples;
    }
    class Header { public bool Active; }
    [XmlRoot("bad name")] class Invalid {}
  `,`
    string Render() {
      using var output = new StringWriter();
      var value = new Packet { Header = new Header { Active = true }, Samples = new int[] {2,5} };
      new XmlSerializer(typeof(Packet)).Serialize(output,value);
      return output.ToString();
    }
    void BadName() => new XmlSerializer(typeof(Invalid)).Serialize(new StringWriter(),new Invalid());
  `);
  assert.match(instance.invoke('Render'),/<Packet>\s*<Header>\s*<Active>true<\/Active>\s*<\/Header>\s*<sample>2<\/sample>\s*<sample>5<\/sample>\s*<\/Packet>$/);
  assert.throws(()=>instance.invoke('BadName'),/Invalid XML name/);
});

test('XML serializer charges repeated items against the execution budget',async t=>{
  const instance = await fixture(t,'class Samples { [XmlElement("item")] public int[] Items; }',`
    void Render(int[] data) {
      using var writer = new StringWriter();
      new XmlSerializer(typeof(Samples)).Serialize(writer,new Samples { Items = data });
    }
  `,{maxSteps:150});
  instance.invoke('Render',[1]);
  assert.throws(()=>instance.invoke('Render',Array(150).fill(1)),/limit/i);
});

test('XML serializer limits cyclic graphs and leaves the writer untouched on error',async t=>{
  const instance = await fixture(t,'class Node { public Node Next; }',`
    string Render() {
      using var output = new StringWriter();
      output.Write("original");
      var value = new Node();
      value.Next = value;
      try { new XmlSerializer(typeof(Node)).Serialize(output,value); }
      catch (InvalidOperationException) { return output.ToString(); }
      return "unexpected";
    }
  `);
  assert.equal(instance.invoke('Render'),'original');
});

test('XML serializer rejects untrusted descriptors, writers and members without host calls',async t=>{
  let touched = false;
  const external = {
    get Write(){ touched=true; return ()=>{}; },
    get Name(){ touched=true; return 'Example'; },
    toString(){ touched=true; return 'payload'; }
  };
  const instance = await fixture(t,'class Record { public object Data; }',`
    void BadWriter() => new XmlSerializer(typeof(Record)).Serialize(External,new Record());
    void BadType() => new XmlSerializer(External);
    void BadValue() => new XmlSerializer(typeof(Record)).Serialize(new StringWriter(),new Record {Data = External});
    void BadRoot() => new XmlSerializer(typeof(Record)).Serialize(new StringWriter(),External);
  `,{globals:{External:external}});
  assert.throws(()=>instance.invoke('BadWriter'),/local StringWriter/);
  assert.throws(()=>instance.invoke('BadType'),/script type/);
  assert.throws(()=>instance.invoke('BadValue'),/XML scalar/);
  assert.throws(()=>instance.invoke('BadRoot'),/root type/);
  assert.equal(touched,false);
});
