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
