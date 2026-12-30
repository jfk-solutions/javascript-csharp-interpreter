import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('invariant provider for numeric conversions',async () => {
  const script = await new CSharpInterpreter().createAsync('using System.Globalization; using System;' +
    'class C { string Run(string s) => Convert.ToString(Convert.ToDouble(s,CultureInfo.InvariantCulture),CultureInfo.InvariantCulture); }');
  assert.equal(script.invoke('Run','123.50'),'123.5');
});

test('JSON serialization binds constructor parameters to public properties',async () => {
  const script = await new CSharpInterpreter().createAsync(
    'using System.Text.Json; using System.Text.Json.Serialization;' +
    'class Packet { public string Id {get;} public int Count {get;} private string Secret => "hidden";' +
    ' [JsonConstructor] public Packet(string id, int count) { Id = id; Count = count; }' +
    ' public string Encode() => JsonSerializer.Serialize(this); }' +
    'class Test { string Run(string s) { try { return JsonSerializer.Deserialize<Packet>(s).Encode(); }' +
    ' catch(JsonException ex) { return "error"; } } }','Test');
  assert.equal(script.invoke('Run','{"Count":2,"Id":"ok","__proto__":false}'),'{"Id":"ok","Count":2}');
  assert.equal(script.invoke('Run','{'),'error');
  assert.equal(script.invoke('Run','{"Id":42}'),'error');
});

test('in-memory SVG attribute updates preserve other markup and escape inserted values',async () => {
  const script = await new CSharpInterpreter().createAsync(
    'using System.Xml.Linq; using System.Linq;' +
    'class C { string Render(string source,string style) { var doc = XDocument.Parse(source);' +
    ' var path = doc.Descendants().FirstOrDefault(n => n.Name.LocalName == "path");' +
    ' path.Attribute("style").SetValue(style); return doc.ToString(); }' +
    ' object Load() => XDocument.Load("unavailable"); }');
  assert.equal(script.invoke('Render','<svg xmlns:s="urn:test"><s:path style="old"/></svg>','x&"'),
    '<svg xmlns:s="urn:test"><s:path style="x&amp;&quot;"/></svg>');
  assert.throws(() => script.invoke('Render','<!DOCTYPE svg><svg/>','x'),/Invalid XML/);
  assert.throws(() => script.invoke('Load'),/Unavailable/);
});
