import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('XML collection wrappers round trip typed DTO lists, arrays and default item names',async t=>{
  const instance = await fixture(t,`
    class Row {
      [XmlAttribute] public int Id;
      [XmlText] public string Value;
    }
    class Report {
      [XmlArray(ElementName="rows"), XmlArrayItem("row",typeof(Row))] public List<Row> Data { get; set; }
      [XmlArrayItemAttribute(ElementName="label")] public string[] Labels;
      public List<int> Scores;
      [XmlArray("nested"), XmlArrayItem(Type=typeof(Row))] public Row[] Extra;
    }
  `,`
    string RoundTrip(string input) {
      var serializer = new XmlSerializer(typeof(Report));
      var value = (Report)serializer.Deserialize(new StringReader(input));
      if (value.Data.Count != 2 || value.Data[1].Id != 7 || value.Data[1].Value != "a&b") return "rows";
      if (value.Labels.Length != 1 || value.Labels[0] != "x" || value.Scores[0] != 4) return "scalars";
      if (value.Extra.Length != 1 || value.Extra[0].Id != 9) return "default";
      value.Data.Add(new Row { Id = 11, Value = "added" });
      var writer = new StringWriter();
      serializer.Serialize(writer,value);
      var result = writer.ToString();
      var again = (Report)serializer.Deserialize(new StringReader(result));
      return again.Data.Count == 3 && again.Scores.Count == 1 ? result : "roundtrip";
    }
  `);
  const output = instance.invoke('RoundTrip',`<Report>
    <rows><row Id="5">first</row><other/><row Id="7">a&amp;b</row></rows>
    <Labels><label>x</label></Labels><Scores><int>4</int></Scores>
    <nested><Row Id="9">nine</Row></nested></Report>`);
  assert.match(output,/<rows>\s*<row Id="5">first<\/row>\s*<row Id="7">a&amp;b<\/row>\s*<row Id="11">added<\/row>\s*<\/rows>/);
  assert.match(output,/<Labels>\s*<label>x<\/label>\s*<\/Labels>/);
  assert.match(output,/<nested>\s*<Row Id="9">nine<\/Row>\s*<\/nested>/);
});

test('XML collection wrappers distinguish missing, nil and empty lists and reject type selection',async t=>{
  const instance = await fixture(t,`
    class Group {
      [XmlArray("data"), XmlArrayItem("number")] public List<int> Values = new List<int> { 7 };
    }
  `,`
    int Read(string text) {
      try {
        var group = (Group)new XmlSerializer(typeof(Group)).Deserialize(new StringReader(text));
        if (group.Values == null) return -1;
        return group.Values.Count;
      } catch (InvalidOperationException) { return -2; }
    }
  `);
  const attr = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';
  assert.equal(instance.invoke('Read','<Group/>'),1);
  assert.equal(instance.invoke('Read','<Group><data/></Group>'),0);
  assert.equal(instance.invoke('Read','<Group '+attr+'><data xsi:nil="true"/></Group>'),-1);
  assert.equal(instance.invoke('Read','<Group><data/><data/></Group>'),-2);
  assert.equal(instance.invoke('Read','<Group '+attr+'><data xsi:type="Other"/></Group>'),-2);
  assert.equal(instance.invoke('Read','<Group '+attr+'><data><number xsi:type="Other"/></data></Group>'),-2);
});

test('XML serializer reads attributed DTOs, repeated elements, nested fields and mixed character data',async t=>{
  const instance = await fixture(t,`
    class BaseRecord { [XmlAttribute(AttributeName="id")] public long Id; }
    [XmlRoot(ElementName="board")] class Board : BaseRecord {
      [XmlAttribute("xmlns")] public string Namespace;
      [XmlElement(ElementName="label")] public List<Caption> Captions { get; set; }
      [XmlElement("n")] public int[] Data;
      public Header Header;
      public int Protected { get; private set; } = 11;
      [XmlIgnore] public string Secret = "hidden";
    }
    class Header { public bool Active; public decimal Price; }
    class Caption {
      [XmlAttribute("x")] public int Left;
      [XmlText] public string Title { get; set; }
    }
  `,`
    string Read(string xml) {
      using var reader = new StringReader(xml);
      var serializer = new XmlSerializer(typeof(Board));
      var b = (Board)serializer.Deserialize(reader);
      if (reader.Peek() != -1 || b.Protected != 11 || b.Secret != "hidden") return "mutation";
      if (!b.Header.Active || b.Header.Price != 2.5m || b.Data[1] != -8) return "values";
      if (b.Captions.Count != 2 || b.Captions[1].Left != 11 || b.Captions[0].Title != "a & b") return "list";
      return b.Id.ToString() + "/" + b.Namespace + "/" + b.Captions[1].Title;
    }
  `);
  assert.equal(instance.invoke('Read',`<?xml version="1.0"?>
    <board xmlns="urn:fixture" id="9223372036854775807">
      <label x="7">a &amp; b</label>
      <label x="11">a<![CDATA[<item>]]><!-- skip -->&#x21;</label>
      <Header><Active>1</Active><Price>2.50</Price></Header>
      <n>4</n><n>-8</n><Secret>untrusted</Secret><Protected>0</Protected>
    </board>`),'9223372036854775807/urn:fixture/a<item>!');
});

test('XML serializer round trips through a managed stream reader',async t=>{
  const instance = await fixture(t,'class Item { public string Name { get; set; } public int Count; }',`
    string RoundTrip(string value) {
      using var output = new StringWriter();
      var serializer = new XmlSerializer(typeof(Item));
      serializer.Serialize(output,new Item { Name = value, Count = 5 });
      var bytes = System.Text.Encoding.Unicode.GetBytes(output.ToString());
      using var input = new StreamReader(new MemoryStream(bytes), System.Text.Encoding.Unicode);
      var item = (Item)serializer.Deserialize(input);
      return item.Name + "/" + item.Count;
    }
  `);
  assert.equal(instance.invoke('RoundTrip','<b>ä 😀&'),'<b>ä 😀&/5');
});

test('XML deserialization rejects input-directed types, external factories and untrusted readers',async t=>{
  let touched = false;
  const external = { get ReadToEnd(){ touched = true; return () => '<Record />'; } };
  const host = ()=>{ touched = true; return {}; };
  const instance = await fixture(t,'class Record { public byte Count; public Foreign Value; }',`
    void ForeignReader() => new XmlSerializer(typeof(Record)).Deserialize(External);
    bool Invalid(string xml) {
      try { new XmlSerializer(typeof(Record)).Deserialize(new StringReader(xml)); }
      catch (InvalidOperationException) { return true; }
      return false;
    }
  `,{globals:{External:external},classes:{Foreign:host}});
  assert.throws(()=>instance.invoke('ForeignReader'),/local StringReader/);
  for (const xml of [
    '<!DOCTYPE Record [<!ENTITY x "test">]><Record>&x;</Record>',
    '<Record>&unknown;</Record>', '<Wrong/>', '<Record><Count>256</Count></Record>',
    '<Record><Value/></Record>', '<Record><Count>1</Count><Count>2</Count></Record>',
    '<Record xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="Foreign"/>'
  ]) assert.equal(instance.invoke('Invalid',xml),true,xml);
  assert.equal(touched,false);
});

test('XML parsing keeps execution and graph limits outside script catch blocks',async t=>{
  const instance = await fixture(t,'class Node { public Node Next; }',`
    void Read(string xml) {
      try { new XmlSerializer(typeof(Node)).Deserialize(new StringReader(xml)); }
      catch (Exception) {}
    }
  `);
  assert.throws(()=>instance.invoke('Read','<Node>'+'<Next>'.repeat(64)+'</Next>'.repeat(64)+'</Node>'),/graph limit/);
  assert.throws(()=>instance.invoke('Read','<Node>'+'a'.repeat(100000)+'</Node>'),/limit/i);
});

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

test('XML byte arrays use Base64 for scalar content and retain explicit numeric lists',async t=>{
  const instance = await fixture(t,`
    class Blob { [XmlText(DataType="base64Binary")] public byte[] Bytes; }
    class Packet {
      [XmlAttribute("id")] public System.Byte[] Id;
      [XmlElement("raw",DataType="base64Binary")] public byte[] Data { get; set; }
      public byte[] Empty;
      public byte[] Optional;
      public Blob Nested;
      [XmlArray("values"),XmlArrayItem("v")] public byte[] Items;
    }
  `,`
    string RoundTrip(string input) {
      var serializer = new XmlSerializer(typeof(Packet));
      var packet = (Packet)serializer.Deserialize(new StringReader(input));
      if (packet.Id[0] != 255 || packet.Data.Length != 3 || packet.Data[1] != 128) return "decode";
      if (packet.Empty.Length != 0 || packet.Optional != null || packet.Nested.Bytes[1] != 42) return "shape";
      if (packet.Items.Length != 2 || packet.Items[1] != 254) return "array";
      using var writer = new StringWriter();
      serializer.Serialize(writer,packet);
      var other = (Packet)serializer.Deserialize(new StringReader(writer.ToString()));
      return other.Data[2] == 255 && other.Empty.Length == 0 ? writer.ToString() : "roundtrip";
    }
  `);
  const result = instance.invoke('RoundTrip',`<Packet xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="/w==">
    <raw> AI D
    / </raw><Empty/><Optional xsi:nil="true"/><Nested>ACo=</Nested>
    <values><v>0</v><v>254</v></values></Packet>`);
  assert.match(result,/<Packet id="\/w==">/);
  assert.match(result,/<raw>AID\/<\/raw>/);
  assert.match(result,/<Nested>ACo=<\/Nested>/);
  assert.match(result,/<values>\s*<v>0<\/v>\s*<v>254<\/v>\s*<\/values>/);
  assert.doesNotMatch(result,/Optional/);
});

test('XML byte arrays reject malformed input, respect limits and never read array getters',async t=>{
  const instance = await fixture(t,'class Blob { public byte[] Data; }',`
    bool Invalid(string input) {
      try { new XmlSerializer(typeof(Blob)).Deserialize(new StringReader(input)); }
      catch (InvalidOperationException) { return true; }
      return false;
    }
    void Write(byte[] data) {
      new XmlSerializer(typeof(Blob)).Serialize(new StringWriter(), new Blob {Data=data});
    }
  `,{maxSteps:300});
  for (const raw of ['<other/>','!@#$','AA=A','/w=']) {
    assert.equal(instance.invoke('Invalid','<Blob><Data>'+raw+'</Data></Blob>'),true);
  }
  instance.invoke('Write',[0,255]);
  assert.throws(()=>instance.invoke('Write',Array(512).fill(0)),/limit/i);
  let touched = false;
  const unsafe = Object.defineProperty([],0,{get(){ touched=true; return 42; }});
  assert.throws(()=>instance.invoke('Write',unsafe),/byte/i);
  assert.equal(touched,false);
});
