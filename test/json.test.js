import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

async function example(t,body,types = '') {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Text.Json;
    using System.Text.Json.Serialization;
    using System.Collections.Generic;
    ${types}
    class Example { ${body} }
  `,'Example');
  t.after(()=>instance.dispose());
  return instance;
}

test('JSON binding resolves short names in caller and declaration scopes with constructor mapping',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Text.Json;
    using System.Text.Json.Serialization;
    namespace First {
      class Row { [JsonPropertyName("key")] public string Id {get;set;} }
      class Base { public List<Row> Rows {get;set;} }
      class Packet : Base {
        [JsonPropertyName("top")] public Row FirstRow {get;}
        [JsonConstructor] public Packet(Row firstRow) { FirstRow = firstRow; }
      }
      class Reader {
        string Read(string text) => JsonSerializer.Serialize(JsonSerializer.Deserialize<Packet>(text));
        string Dom(string text) => JsonSerializer.Serialize(JsonDocument.Parse(text).RootElement.Deserialize<Packet>());
        string Other(string text) => JsonSerializer.Serialize(JsonSerializer.Deserialize<Second.Packet>(text));
      }
    }
    namespace Second {
      class Row { [JsonPropertyName("id")] public int Number {get;set;} }
      class Base { public bool Wrong {get;set;} }
      class Packet : First.Base { public Row[] Extra { get; set; } }
    }
  `,'First.Reader');
  t.after(()=>script.dispose());
  const first = '{"top":{"key":"a"},"Rows":[{"key":"b"}]}';
  const second = '{"Extra":[{"id":2}],"Rows":[{"key":"c"}]}';
  assert.equal(script.invoke('Read',first),first);
  assert.equal(script.invoke('Other',second),second);
  assert.equal(script.invoke('Dom',first),first);
});

test('closed generic DTOs apply directional JsonIgnore before evaluating a getter or binding input',async t=>{
  const script = await example(t,`
    string Edit(string text) => JsonSerializer.Serialize(JsonSerializer.Deserialize<Data.Envelope<Data.Row>>(text));
    string Plain(string text) => JsonSerializer.Serialize(JsonSerializer.Deserialize<Data.Envelope<int>>(text));
  `,`
    namespace Data {
      class Row {
        [JsonPropertyName("token"),JsonIgnore(Condition=JsonIgnoreCondition.WhenWriting)]
        public string Token { get; set; }
        [JsonPropertyName("origin"),JsonIgnore(Condition=JsonIgnoreCondition.WhenReading)]
        public string Source { get; set; } = "local";
        public bool Accepted => Token == "ok";
        [JsonIgnore] public string Secret => throw new Exception();
      }
      class Envelope<T> { [JsonPropertyName("items")] public List<T> Values {get;set;} }
    }
  `);
  assert.equal(script.invoke('Edit','{"items":[{"token":"ok","origin":42}]}'),
    '{"items":[{"origin":"local","Accepted":true}]}');
  assert.equal(script.invoke('Plain','{"items":[0,1]}'),'{"items":[0,1]}');
});

test('JSON DTOs retain nullable element types after empty and populated collection reads',async t=>{
  const script = await example(t,`
    string Edit(string input) {
      var model = JsonSerializer.Deserialize<Model>(input);
      model.Values.Add(0);
      if (model.Values[0].HasValue != (model.Values.Count == 1)) return "list";
      if (model.History[0].HasValue || model.History[1].GetValueOrDefault() != 5) return "array";
      var options = new JsonSerializerOptions { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingDefault };
      return JsonSerializer.Serialize(model,options);
    }
    string Read(string input) => JsonSerializer.Serialize(JsonSerializer.Deserialize<Model>(input));
  `,`
    class Model {
      public List<int?>? Values { get; set; } = new List<int?> { 4 };
      public int?[] History { get; set; }
      public IReadOnlyList<string?> Labels { get; set; }
      public int? Score { get; set; }
    }
  `);
  assert.equal(script.invoke('Edit','{"Values":[],"History":[null,5],"Labels":[],"Score":0}'),
    '{"Values":[0],"History":[null,5],"Labels":[],"Score":0}');
  assert.equal(script.invoke('Edit','{"Values":[null],"History":[null,5],"Labels":[null],"Score":null}'),
    '{"Values":[null,0],"History":[null,5],"Labels":[null]}');
  assert.equal(script.invoke('Read','{}'),'{"Values":[4],"History":null,"Labels":null,"Score":null}');
  assert.equal(script.invoke('Read','{"Values":null}'),'{"Values":null,"History":null,"Labels":null,"Score":null}');
});

test('JSON dictionaries retain nullable values when read and modified',async t=>{
  const script = await example(t,`
    string Edit(string input) {
      var map = JsonSerializer.Deserialize<Dictionary<string,int?>>(input);
      if (map["missing"].HasValue || map["value"].GetValueOrDefault() != 5) return "values";
      map["missing"] = 0;
      return JsonSerializer.Serialize(map);
    }
    string Read(string input) => JsonSerializer.Serialize(JsonSerializer.Deserialize<IReadOnlyDictionary<string,int?>>(input));
  `);
  assert.equal(script.invoke('Edit','{"missing":null,"value":5}'),'{"missing":0,"value":5}');
  assert.equal(script.invoke('Read','{}'),'{}');
});

test('JSON naming policies apply to typed input, anonymous output and dictionary keys independently',async t=>{
  const script = await example(t,`
    string Convert(string input) {
      var options = new JsonSerializerOptions {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        WriteIndented = true,
        IncludeFields = true
      };
      var message = JsonSerializer.Deserialize<Message>(input,options);
      var output = new JsonSerializerOptions(options) { IgnoreReadOnlyProperties = true };
      return JsonSerializer.Serialize(message,output);
    }
    string Keys() {
      var data = new Dictionary<string,int> { { "MaxSpeed", 40 } };
      var options = new JsonSerializerOptions { DictionaryKeyPolicy = JsonNamingPolicy.CamelCase };
      return JsonSerializer.Serialize(new { Limits = data },options);
    }
    string Rename(string text) => JsonNamingPolicy.CamelCase.ConvertName(text);
  `,`
    class Message {
      public string URLValue {get;set;}
      [JsonPropertyName("display_name")] public string Label {get;set;}
      public int Total;
      public int Double => Total * 2;
      [JsonIgnore] public string Secret {get;set;}
      [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] public int Retries {get;set;}
    }
  `);
  assert.equal(script.invoke('Convert','{"urlValue":"a","URLVALUE":"b","DISPLAY_NAME":"c","TOTAL":7,"Secret":"hidden"}'),
    '{\n  "urlValue": "b",\n  "display_name": "c",\n  "total": 7\n}');
  assert.equal(script.invoke('Keys'),'{"Limits":{"maxSpeed":40}}');
  assert.equal(script.invoke('Rename','HTTPServer'),'httpServer');
});

test('JSON options exclude private accessors and ignored getters and protect global defaults',async t=>{
  const script = await example(t,`
    string Read(string text) => JsonSerializer.Serialize(JsonSerializer.Deserialize<Settings>(text));
    void Change() { JsonSerializerOptions.Default.WriteIndented = true; }
  `,`
    class Settings {
      public string PrivateWrite { get; private set; } = "fixed";
      public string PrivateRead { private get; set; }
      [JsonIgnore] public string Failure => throw new Exception("do not evaluate");
      public int Count;
    }
  `);
  assert.throws(()=>script.invoke('Change'),/Read-only/);
  assert.equal(script.invoke('Read','{"PrivateWrite":"change","PrivateRead":"hidden","Count":1}'),
    '{"PrivateWrite":"fixed"}');
});

test('JSON document and element round trips detach clones from source disposal',async t=>{
  const script = await example(t,`
    string Copy() {
      var doc = JsonSerializer.SerializeToDocument(new { Label = "green", Items = new[] {5,6} });
      var copy = doc.RootElement.Clone();
      doc.Dispose();
      if (!copy.GetProperty("Label").ValueEquals("green")) return null;
      foreach (var item in copy.EnumerateObject())
        if (item.NameEquals("Items"))
          return JsonSerializer.SerializeToElement(item.Value.Deserialize<int[]>()).GetRawText();
      return null;
    }
    string Convert() {
      using var doc = JsonSerializer.SerializeToDocument(new[] {3,4});
      return JsonSerializer.Serialize(new[] {doc.Deserialize<int[]>(),JsonSerializer.Deserialize<int[]>(doc.RootElement)});
    }
  `);
  assert.equal(script.invoke('Copy'),'[5,6]');
  assert.equal(script.invoke('Convert'),'[[3,4],[3,4]]');
});

test('object arrays and string-key dictionaries preserve JSON elements and null values',async t=>{
  const script = await example(t,`
    string Inspect(string input) {
      var items = JsonSerializer.Deserialize<object[]>(input);
      var first = (JsonElement)items[0];
      return first.GetProperty("count").GetRawText() + "/" + JsonSerializer.Serialize(items);
    }
    string Dictionary(string input) {
      var map = JsonSerializer.Deserialize<Dictionary<string,object>>(input);
      return JsonSerializer.Serialize(map);
    }
    string Indent(string input) => JsonSerializer.Serialize(JsonSerializer.Deserialize<object>(input),
      new JsonSerializerOptions { WriteIndented = true });
  `);
  const values = '[{"count":18446744073709551615},[1,2],null,true,"text"]';
  assert.equal(script.invoke('Inspect',values),'18446744073709551615/'+values);
  const map = '{"values":'+values+',"__proto__":42}';
  assert.equal(script.invoke('Dictionary',map),map);
  assert.equal(script.invoke('Indent','{"values": [18446744073709551615, 1.200]}'),
    '{\n  "values": [\n    18446744073709551615,\n    1.200\n  ]\n}');
});

test('JSON byte arrays round trip as Base64 while byte lists remain numeric',async t=>{
  const script = await example(t,`
    string Edit(string input) {
      var packet = JsonSerializer.Deserialize<Packet>(input);
      if (packet.Data.Length != 3 || packet.Data[1] != 128) return "decode";
      packet.Data[0] = 248;
      return JsonSerializer.Serialize(packet);
    }
    string Raw(byte[] bytes) => JsonSerializer.Serialize(bytes);
    string Host(object bytes) => JsonSerializer.Serialize(bytes);
    string Binary() => JsonSerializer.Serialize(JsonSerializer.SerializeToUtf8Bytes(42));
    string Read(string text) {
      try { return JsonSerializer.Serialize(JsonSerializer.Deserialize<byte[]>(text)); }
      catch (JsonException) { return "invalid"; }
    }
  `,`
    class Packet {
      public System.Byte[] Data {get;set;}
      public byte[]? Empty {get;set;}
      public List<byte> Values {get;set;}
    }
  `);
  assert.equal(script.invoke('Edit','{"Data":"AID/","Empty":"","Values":[0,128,255]}'),
    '{"Data":"+ID/","Empty":"","Values":[0,128,255]}');
  assert.equal(script.invoke('Binary'),'"NDI="');
  assert.equal(script.invoke('Raw',[255]),'"/w=="');
  assert.equal(script.invoke('Read','null'),'null');
  assert.equal(script.invoke('Read','" A Q I = "'),'"AQI="');
  for (const bad of ['"////="','"AA?="','[1,2]','true']) assert.equal(script.invoke('Read',bad),'invalid');
  let touched = false;
  const typed = Object.defineProperty(new Uint8Array([0,255]),'length',{get(){ touched=true; return 0; }});
  assert.equal(script.invoke('Host',typed),'"AP8="');
  const accessor = Object.defineProperty([],0,{get(){ touched=true; return 42; }});
  assert.throws(()=>script.invoke('Raw',accessor),/byte/i);
  assert.equal(touched,false);
});

test('JsonElement reads checked Base64 values and rejects non-string tokens',async t=>{
  const script = await example(t,`
    string Read(string text) {
      var item = JsonDocument.Parse(text).RootElement;
      try {
        if (!item.TryGetBytesFromBase64(out var bytes)) return bytes == null ? "invalid" : "unexpected";
        return JsonSerializer.SerializeToElement(item.GetBytesFromBase64()).GetString();
      } catch (InvalidOperationException) { return "kind"; }
    }
  `);
  assert.equal(script.invoke('Read','"AQI="'),'AQI=');
  assert.equal(script.invoke('Read','""'),'');
  assert.equal(script.invoke('Read','"bad"'),'invalid');
  assert.equal(script.invoke('Read','null'),'kind');
});

test('UTF-8 overloads reject malformed bytes and never coerce foreign inputs or policies',async t=>{
  const script = await example(t,`
    string Decode(object bytes) => JsonSerializer.Deserialize<string>(bytes);
    string Parse(byte[] bytes) => JsonDocument.Parse(bytes).RootElement.GetString();
    string RoundTrip(string value) => Decode(JsonSerializer.SerializeToUtf8Bytes(value));
    string Policy(object policy) => JsonSerializer.Serialize(new { A = 1 },
      new JsonSerializerOptions { PropertyNamingPolicy = policy });
  `);
  const bytes = new TextEncoder().encode('"é"');
  assert.equal(script.invoke('Decode',bytes),'é');
  assert.equal(script.invoke('Parse',Array.from(bytes)),'é');
  assert.equal(script.invoke('RoundTrip','price €'),'price €');
  let invoked = false;
  const typed = Object.defineProperty(bytes,'length',{get() { invoked = true; return 0; }});
  assert.equal(script.invoke('Decode',typed),'é');
  const trap = {toString() { invoked = true; },ConvertName() { invoked = true; }};
  const accessor = Object.defineProperty([],0,{get() { invoked = true; return 0; }});
  for (const data of [[34,255,34],[256],accessor,trap])
    assert.throws(()=>script.invoke('Decode',data),/JSON|UTF-8/);
  assert.throws(()=>script.invoke('Policy',trap),/naming policy/);
  assert.equal(invoked,false);
});
