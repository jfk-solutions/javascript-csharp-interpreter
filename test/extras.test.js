import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('Explicit interpolated handlers format typed values, align and clear',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System.Runtime.CompilerServices;
    using System.Globalization;
    class Example {
      string Run() {
        var h = new DefaultInterpolatedStringHandler(4,5,CultureInfo.InvariantCulture);
        h.AppendLiteral("{");
        h.AppendFormatted<long>(-1L,"X");
        h.AppendFormatted(42,5,"D3");
        h.AppendFormatted("a",-3);
        h.AppendFormatted(true);
        h.AppendFormatted((string)null,2);
        h.AppendLiteral("}");
        string before = h.ToString();
        return (before == h.ToStringAndClear() ? before : "error") + h.ToString();
      }
      string Localized() {
        var h = new DefaultInterpolatedStringHandler(0,1,new CultureInfo("de-DE"));
        h.AppendFormatted(1234.5m,"N2");
        return h.ToStringAndClear();
      }
      string Buffered() {
        System.Span<char> buffer = stackalloc char[3];
        var h = new DefaultInterpolatedStringHandler(0,1,null,buffer);
        h.AppendLiteral("abc");
        buffer[0] = 'A';
        h.AppendFormatted(buffer,-4);
        buffer[1] = 'B';
        string text = h.ToString();
        h.Clear();
        return text + h.ToString();
      }
    }
  `,'Example');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'{FFFFFFFFFFFFFFFF  042a  True  }');
  assert.equal(script.invoke('Localized'),'1.234,50');
  assert.equal(script.invoke('Buffered'),'AbcAbc ');
});

test('Explicit interpolated handlers bound total size and never coerce host values',async t=>{
  let touched = false;
  const external = {
    get NumberFormat(){ touched = true; throw new Error('member'); },
    get ToString(){ touched = true; throw new Error('member'); },
    toString(){ touched = true; throw new Error('conversion'); },
  };
  const script = await new CSharpInterpreter({globals:{External:external}}).createAsync(`
    using System.Runtime.CompilerServices;
    class Example {
      string Run(int width) {
        var h = new DefaultInterpolatedStringHandler(0,1,External);
        h.AppendLiteral("#");
        h.AppendFormatted(1,width);
        return h.ToStringAndClear();
      }
      void Bad() {
        var h = new DefaultInterpolatedStringHandler(0,1);
        h.AppendFormatted(External);
      }
    }
  `,'Example');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run',3),'#  1');
  assert.throws(()=>script.invoke('Run',1048576),/limit/);
  assert.throws(()=>script.invoke('Run',-2147483648),/limit/);
  assert.throws(()=>script.invoke('Bad'),/scalar/);
  assert.equal(touched,false);
});

test('RuntimeHelpers hashes object identity without inspecting host objects or dispatching overrides',async t=>{
  let touched = false;
  const external = {
    get GetHashCode(){ touched = true; throw new Error('member'); },
    toString(){ touched = true; throw new Error('conversion'); },
  };
  const script = await new CSharpInterpreter({globals:{External:external}}).createAsync(`
    using System.Runtime.CompilerServices;
    class Item {
      public int Id;
      public override int GetHashCode() => throw new System.Exception();
    }
    class Example {
      Item item = new Item();
      int Host() => RuntimeHelpers.GetHashCode(External);
      bool Check() {
        var alias = item;
        int before = RuntimeHelpers.GetHashCode(item);
        alias.Id = 7;
        return before == RuntimeHelpers.GetHashCode(alias)
          && before != RuntimeHelpers.GetHashCode(new Item())
          && RuntimeHelpers.GetHashCode(null) == 0
          && RuntimeHelpers.GetHashCode("abc") == RuntimeHelpers.GetHashCode("abc");
      }
    }
  `,'Example');
  t.after(()=>script.dispose());
  const hash = script.invoke('Host');
  assert.equal(Number.isInteger(hash),true);
  assert.equal(script.invoke('Check'),true);
  assert.equal(script.invoke('Host'),hash);
  assert.equal(touched,false);
});

test('RuntimeHelpers inspects closed generic storage without invoking getters or initializers',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    using System.Runtime.CompilerServices;
    enum Code { A, B }
    struct Plain {
      static Plain() { throw new Exception(); }
      public static object Ignored;
      public string Computed => throw new Exception();
      private Guid id;
      public int? Count {get;set;}
      public Code State;
    }
    struct Box<T> { private T stored; }
    readonly record struct Pair<T>(int Key, T Value);
    struct Mixed { public string Text {get;set;} }
    class Example {
      bool Inspect<T>() => RuntimeHelpers.IsReferenceOrContainsReferences<T>();
      bool PlainTypes() => !Inspect<Plain>() && !Inspect<Box<Plain>>() && !Inspect<Pair<int?>>()
        && !Inspect<KeyValuePair<int,DateTime>>() && !Inspect<(int,Code)>();
      bool References() => Inspect<string>() && Inspect<int[]>() && Inspect<Example>()
        && Inspect<Box<Mixed>>() && Inspect<Pair<string>>() && Inspect<(int,string)>()
        && Inspect<KeyValuePair<int,object>>() && Inspect<Mixed?>();
    }
  `,'Example');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('PlainTypes'),true);
  assert.equal(script.invoke('References'),true);
});

test('RuntimeHelpers bounds recursive and wide metadata walks',async t=>{
  const script = await new CSharpInterpreter({maxSteps:100}).createAsync(`
    using System.Runtime.CompilerServices;
    struct Cycle { public Cycle Child; }
    struct Wide { ${Array.from({length:100},(_,i)=>'public int A'+i+';').join(' ')} }
    class Example {
      bool Recursive() => RuntimeHelpers.IsReferenceOrContainsReferences<Cycle>();
      bool Many() => RuntimeHelpers.IsReferenceOrContainsReferences<Wide>();
    }
  `,'Example');
  t.after(()=>script.dispose());
  assert.throws(()=>script.invoke('Recursive'),/Recursive struct layout/);
  assert.throws(()=>script.invoke('Many'),/limit/i);
});

test('histogram measurements are synchronous primitive snapshots scoped to one meter',async()=>{
  const events = [];
  const instance = await new CSharpInterpreter({onMeasurement:sample=>events.push(sample)}).createAsync(`
    using System.Diagnostics.Metrics;
    class C {
      Meter meter = new Meter("Demo","1.0");
      Histogram<double> latency;
      public C() { latency = meter.CreateHistogram<double>("elapsed","ms","Elapsed time"); }
      bool Run() {
        latency.Record(1.25);
        meter.CreateHistogram<System.Int64>("items").Record(9007199254740993L);
        meter.CreateHistogram<decimal>("charge").Record(0.5m);
        return latency.Enabled && !latency.IsObservable && latency.Meter.Version == "1.0"
          && latency.Description == "Elapsed time" && latency.Unit == "ms"
          && latency == meter.CreateHistogram<double>("elapsed","ms","Elapsed time");
      }
      bool Stop() {
        meter.Dispose(); meter.Dispose();
        latency.Record(99);
        meter.CreateHistogram<int>("late").Record(10);
        return latency.Enabled;
      }
    }`);
  assert.equal(instance.invoke('Run'),true);
  assert.deepEqual(events,[
    {meter:'Demo',name:'elapsed',value:1.25,unit:'ms'},
    {meter:'Demo',name:'items',value:9007199254740993n},
    {meter:'Demo',name:'charge',value:0.5}
  ]);
  assert.equal(instance.invoke('Stop'),false);
  assert.equal(events.length,3);
  instance.dispose();
});

test('metrics are silent by default and a disposed session disconnects retained instruments',async()=>{
  const source = `class Test {
    object Make() {
      var meter = new System.Diagnostics.Metrics.Meter("App");
      var histogram = meter.CreateHistogram<int>("jobs");
      histogram.Record(1);
      return histogram;
    }
  }`;
  const output = [];
  const silent = await new CSharpInterpreter({write:value=>output.push(value)}).createAsync(source);
  assert.equal(silent.invoke('Make').Enabled,false);
  assert.deepEqual(output,[]);
  silent.dispose();
  const active = await new CSharpInterpreter({onMeasurement:event=>output.push(event)}).createAsync(source);
  const instrument = active.invoke('Make');
  assert.equal(instrument.Enabled,true);
  active.dispose();
  instrument.Record(2);
  assert.equal(instrument.Enabled,false);
  assert.deepEqual(output,[{meter:'App',name:'jobs',value:1}]);
});

test('metrics reject unsupported instruments and avoid object coercion on the host boundary',async()=>{
  const samples = [];
  const instance = await new CSharpInterpreter({onMeasurement:s=>samples.push(s)}).createAsync(`
    using System;
    using System.Diagnostics.Metrics;
    class Test {
      Meter meter = new("App");
      void BadType() { meter.CreateHistogram<uint>("unsupported"); }
      void BadValue(dynamic v) { meter.CreateHistogram<int>("jobs").Record(v); }
      void BadUnit(dynamic v) { meter.CreateHistogram<double>("jobs",v); }
      void BadName(dynamic v) { var m = new Meter(v); }
    }`);
  assert.throws(()=>instance.invoke('BadType'),/Unsupported histogram/);
  let touched = false;
  const hostile = {
    get toString() { touched = true; throw new Error('unexpected access'); },
    get valueOf() { touched = true; throw new Error('unexpected access'); }
  };
  for (const method of ['BadValue','BadUnit','BadName'])
    assert.throws(()=>instance.invoke(method,hostile),/Expected .*metric|Expected .*measurement/);
  assert.equal(touched,false);
  assert.deepEqual(samples,[]);
  instance.dispose();
});

test('invariant provider for numeric conversions',async () => {
  const script = await new CSharpInterpreter().createAsync('using System.Globalization; using System;' +
    'class C { string Run(string s) => Convert.ToString(Convert.ToDouble(s,CultureInfo.InvariantCulture),CultureInfo.InvariantCulture); }');
  assert.equal(script.invoke('Run','123.50'),'123.5');
});

test('JSON decimal reads retain exact significands, scale and exponent shifts',async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Text.Json;
    class Test {
      string Read(string text) => JsonSerializer.Serialize(JsonDocument.Parse(text).RootElement.GetDecimal());
      string Try(string text) {
        var element = JsonDocument.Parse(text).RootElement;
        bool ok = element.TryGetDecimal(out var number);
        return JsonSerializer.Serialize(new { ok, number });
      }
      string Typed(string text) => JsonSerializer.Serialize(JsonSerializer.Deserialize<System.Decimal>(text));
      string Optional(string text) => JsonSerializer.Serialize(JsonSerializer.Deserialize<System.Nullable<decimal>>(text));
    }`);
  for (const [input,expected] of [
    ['0.3000000000000000000000000001','0.3000000000000000000000000001'],
    ['1.2300e+2','123.00'],
    ['-0.00','0.00'],
    ['-79228162514264337593543950335','-79228162514264337593543950335'],
    ['79228162514264337593543950335.4','79228162514264337593543950335'],
    ['1e-100','0.0000000000000000000000000000'],
    ['1.5e-28','0.0000000000000000000000000002'],
  ]) {
    assert.equal(instance.invoke('Read',input),expected,input);
    assert.equal(instance.invoke('Typed',input),expected,input);
    assert.equal(instance.invoke('Try',input),'{"ok":true,"number":'+expected+'}',input);
  }
  for (const input of ['79228162514264337593543950335.5','-79228162514264337593543950336','1e+100']) {
    assert.equal(instance.invoke('Try',input),'{"ok":false,"number":0}');
    assert.throws(()=>instance.invoke('Read',input),/outside decimal range/);
    assert.throws(()=>instance.invoke('Typed',input),/outside System.Decimal range/);
  }
  assert.throws(()=>instance.invoke('Typed','"1.0"'),/Unexpected scalar/);
  assert.equal(instance.invoke('Optional','null'),'null');
  assert.equal(instance.invoke('Optional','0.00012300'),'0.00012300');
});

test('JSON decimal properties, nullable defaults and arrays emit exact unquoted UTF-8 numbers',async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Text.Json;
    using System.Text.Json.Serialization;
    class Sample {
      public decimal Price {get;set;}
      public decimal? Discount {get;set;}
      public decimal[] Amounts {get;set;}
    }
    class Test {
      byte[] Run(string text) {
        var data = JsonSerializer.Deserialize<Sample>(text);
        var options = new JsonSerializerOptions { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingDefault };
        return JsonSerializer.SerializeToUtf8Bytes(data,options);
      }
    }`,'Test');
  const run = text=>new TextDecoder().decode(Uint8Array.from(script.invoke('Run',text)));
  const text = '{"Price":123456789012345678901234.56789,"Discount":0.00,"Amounts":[1.2300,79228162514264337593543950335]}';
  assert.equal(run(text),text);
  assert.equal(run('{"Price":0.000,"Discount":null,"Amounts":[]}'),'{"Amounts":[]}');
});

test('JSON document reads exact signed and unsigned 64-bit tokens and rejects overflow',async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Text.Json;
    class Test {
      long Signed(string input) => JsonDocument.Parse(input).RootElement.GetInt64();
      ulong Unsigned(string input) => JsonDocument.Parse(input).RootElement.GetUInt64();
      string Try(string input) {
        var element = JsonDocument.Parse(input).RootElement;
        bool signed = element.TryGetInt64(out long a);
        bool unsigned = element.TryGetUInt64(out ulong b);
        return JsonSerializer.Serialize(new { signed, a, unsigned, b });
      }
    }`);
  assert.equal(instance.invoke('Signed','-9223372036854775808'),-9223372036854775808n);
  assert.equal(instance.invoke('Signed','9223372036854775807'),9223372036854775807n);
  assert.equal(instance.invoke('Unsigned','18446744073709551615'),18446744073709551615n);
  assert.equal(instance.invoke('Unsigned','123'),123);
  assert.equal(instance.invoke('Try','-0'),'{"signed":true,"a":0,"unsigned":false,"b":0}');
  assert.equal(instance.invoke('Try','9007199254740993'),
    '{"signed":true,"a":9007199254740993,"unsigned":true,"b":9007199254740993}');
  assert.equal(instance.invoke('Try','18446744073709551615'),
    '{"signed":false,"a":0,"unsigned":true,"b":18446744073709551615}');
  for (const token of ['-9223372036854775809','18446744073709551616','1.0','1e2','9'.repeat(200)]) {
    assert.equal(instance.invoke('Try',token),'{"signed":false,"a":0,"unsigned":false,"b":0}');
    assert.throws(()=>instance.invoke('Signed',token),/outside long range/);
    assert.throws(()=>instance.invoke('Unsigned',token),/outside ulong range/);
  }
});

test('JSON typed binding retains 64-bit tokens in nested arrays, properties and JSON elements',async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Text.Json;
    class Entry {
      public long[] Values {get;set;}
      public ulong Key {get;set;}
      public JsonElement Metadata {get;set;}
    }
    class Test {
      string Run(string input) => JsonSerializer.Serialize(JsonSerializer.Deserialize<Entry>(input));
      string Unsigned(string input) => JsonSerializer.Serialize(JsonSerializer.Deserialize<System.UInt64>(input));
      string Signed(string input) => JsonSerializer.Serialize(JsonSerializer.Deserialize<long>(input));
      byte[] Bytes(string input) => JsonSerializer.SerializeToUtf8Bytes(JsonSerializer.Deserialize<ulong?>(input));
      ulong RejectObject(object input) => JsonSerializer.Deserialize<ulong>(input);
    }`,'Test');
  const text = '{"Values":[-9223372036854775808,0,9007199254740993],"Key":18446744073709551615,"Metadata":{"n":9223372036854775807}}';
  assert.equal(instance.invoke('Run',text),text);
  assert.equal(instance.invoke('Unsigned','18446744073709551615'),'18446744073709551615');
  assert.equal(instance.invoke('Signed','9223372036854775807'),'9223372036854775807');
  const bytes = instance.invoke('Bytes','18446744073709551615');
  assert.equal(new TextDecoder().decode(Uint8Array.from(bytes)),'18446744073709551615');
  let invoked = false;
  assert.throws(()=>instance.invoke('RejectObject',{toString() { invoked = true; return '1'; }}),/Expected JSON text/);
  assert.equal(invoked,false);
  assert.throws(()=>instance.invoke('Unsigned','-1'),/outside/);
  assert.throws(()=>instance.invoke('Signed','9223372036854775808'),/outside/);
  assert.throws(()=>instance.invoke('Signed','"9223372036854775807"'),/Unexpected scalar/);
});

test('JSON document preserves raw values, enumerates objects and supports checked numeric reads',async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Text.Json;
    class Test {
      string Run(string text) {
        using var doc = JsonDocument.Parse(text);
        var root = doc.RootElement;
        if (!root.TryGetProperty("items", out var items)) return "missing";
        if (items.ValueKind != JsonValueKind.Array) return "wrong kind";
        string result = items.GetArrayLength().ToString();
        foreach (var e in items.EnumerateArray()) {
          if (e.TryGetInt32(out int n)) result += ":" + n;
          else if (e.TryGetDouble(out var d)) result += ":" + e.GetRawText();
        }
        foreach (var p in root.GetProperty("options").EnumerateObject()) {
          if (p.Value.GetBoolean()) result += ":" + p.Name;
        }
        return result + ":" + items[0].GetInt64() + ":" + root.GetProperty("title").GetString();
      }
      string Raw(string text) => JsonDocument.Parse(text).RootElement.GetRawText();
      string Disposed() {
        var doc = JsonDocument.Parse("true");
        var e = doc.RootElement;
        doc.Dispose();
        return e.GetRawText();
      }
    }`);
  assert.equal(script.invoke('Run','{"items":[5,1.20e1],"options":{"on":true,"off":false},"title":"ok"}'),
    '2:5:1.20e1:on:5:ok');
  assert.equal(script.invoke('Run','{}'),'missing');
  assert.equal(script.invoke('Run','{"items":null}'),'wrong kind');
  assert.equal(script.invoke('Raw','  { "x" : [1, 2] } '),'{ "x" : [1, 2] }');
  assert.equal(script.invoke('Raw','{"a":1,"a":2}'),'{"a":1,"a":2}');
  assert.throws(()=>script.invoke('Raw','['.repeat(65) + ']'.repeat(65)),/depth limit/);
  assert.throws(()=>script.invoke('Raw','[{"x":]'));
  assert.throws(()=>script.invoke('Disposed'),/disposed/);
});

test('JSON serializer supports renamed properties, casing, indentation, null omission and UTF-8 bytes',async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Text.Json;
    using System.Text.Json.Serialization;
    class Message {
      [JsonPropertyName("display_name")] public string Name { get; set; }
      public string Optional { get; set; }
    }
    class Test {
      string Anonymous() => JsonSerializer.Serialize(new { Topic = "local", Values = new[] {1,2} });
      byte[] Run(string text) {
        var options = new JsonSerializerOptions {
          WriteIndented = true,
          PropertyNameCaseInsensitive = true,
          DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        };
        var message = JsonSerializer.Deserialize<Message>(text,options);
        return JsonSerializer.SerializeToUtf8Bytes(message,options);
      }
    }`,'Test');
  const bytes = script.invoke('Run','{"DISPLAY_NAME":"unit"}');
  assert.deepEqual(JSON.parse(script.invoke('Anonymous')),{Topic:'local',Values:[1,2]});
  assert.equal(new TextDecoder().decode(Uint8Array.from(bytes)),'{\n  "display_name": "unit"\n}');
});

test('XML constructors build bounded in-memory documents and escape text and attributes',async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Xml.Linq;
    class Test {
      string Run(string value) {
        var doc = new XDocument(new XDeclaration("1.0","utf-8",null),new XElement("items"));
        var attr = new XAttribute("id",1);
        doc.Root.Add(new XElement("item",attr,value));
        doc.Root.Element("item").Attribute("id").SetValue(2);
        return doc.ToString();
      }
      void Loop() { var e = new XElement("item"); e.Add(e); }
      string Namespaced() {
        var ns = XNamespace.Get("urn:local");
        return new XElement(ns + "items",new XElement(ns + "item")).ToString();
      }
    }`);
  assert.equal(script.invoke('Run','<u>&'),'<items>\n  <item id="2">&lt;u&gt;&amp;</item>\n</items>');
  assert.throws(()=>script.invoke('Loop'),/Cyclic XML/);
  assert.equal(script.invoke('Namespaced'),'<items xmlns="urn:local">\n  <item />\n</items>');
});

test('JSON handles inherited properties, nested collections and nullable values',async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Text.Json;
    class BaseEntry { public string Id {get;set;} }
    class Entry : BaseEntry { public int? Value {get;set;} }
    class Batch {
      public Dictionary<string,List<Entry>> Groups {get;set;}
      public HashSet<int> Flags {get;set;}
      public string[] Notes {get;set;}
    }
    class Test {
      string Run(string s) {
        var batch = JsonSerializer.Deserialize<Batch>(s);
        batch.Groups["first"][0].Value = batch.Groups["first"].Count;
        return JsonSerializer.Serialize(batch);
      }
    }`,'Test');
  const batch = {Groups:{first:[{Id:'one',Value:7},{Id:'two',Value:null}]},
    Flags:[1,3,1],Notes:['a"b','<x>','café','a\\','\\\"']};
  const result = script.invoke('Run',JSON.stringify(batch));
  batch.Flags = [1,3];
  batch.Groups.first[0].Value = 2;
  assert.deepEqual(JSON.parse(result),batch);
  assert.ok(result.includes('\\u003Cx\\u003E'));
});

test('JSON rejects scalar overflows, cycles and implicit host serialization',async () => {
  let invoked = false;
  const engine = new CSharpInterpreter({globals:{External:{toJSON() { invoked = true; }}}});
  const script = await engine.createAsync(`
    using System.Text.Json;
    class Test {
      public Test Self => this;
      byte Read(string text) => JsonSerializer.Deserialize<byte>(text);
      string Cycle() => JsonSerializer.Serialize(this);
      string Host() => JsonSerializer.Serialize(External);
      string Options(object options) => JsonSerializer.Serialize("text",options);
    }`);
  assert.equal(script.invoke('Read','255'),255);
  for (const text of ['256','-1','1.5','null','1e999']) assert.throws(() => script.invoke('Read',text));
  assert.throws(() => script.invoke('Cycle'),/cycle/);
  assert.throws(() => script.invoke('Host'),/Expected a script instance/);
  const foreign = Object.create({get WriteIndented() { invoked = true; return true; }});
  assert.throws(() => script.invoke('Options',foreign),/Expected JsonSerializerOptions/);
  assert.equal(invoked,false);
});

test('XML distinguishes direct children and descendants and preserves escaped whitespace',async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Xml.Linq;
    class C {
      string Run(string text, string value) {
        var doc = XDocument.Parse(text);
        var group = doc.Root.Element("group");
        var a = group.Elements("item")[0].Attribute("title");
        a.Value = value;
        return doc.ToString();
      }
      int Count(string text) => XDocument.Parse(text).Root.Element("group").Descendants("item").Length;
    }`);
  const text = '<r><group><item title="a"/><sub><item/></sub></group><item/></r>';
  assert.equal(script.invoke('Count',text),2);
  assert.equal(script.invoke('Run',text,'a\nb'),text.replace('"a"','"a&#xA;b"'));
  assert.throws(() => script.invoke('Run',text,'\0'),/Invalid XML/);
  for (const invalid of ['<r a="1" a="2"/>','<r><!-- a--b --></r>','<r>]]></r>','<r></x>'])
    assert.throws(() => script.invoke('Count',invalid),/Invalid XML/);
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
  assert.throws(() => script.invoke('Load'),/requires mounted virtual files/i);
});

test('XML name lookup resolves scoped prefixes and default namespaces, independent of attribute order',async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Xml.Linq;
    class Test {
      int Count(string text,string uri) {
        XNamespace ns = uri;
        return XDocument.Parse(text).Descendants(ns + "circle").Length;
      }
      string Edit(string text) {
        var doc = XDocument.Parse(text);
        var ns = doc.Root.Name.Namespace;
        var circle = doc.Root.Element(ns + "circle");
        var label = circle.Attribute(XNamespace.Get("urn:labels") + "id");
        label.Value = circle.Name.NamespaceName + "-" + circle.Attribute("id").Value;
        return doc.ToString();
      }
      string Language(string text) => XDocument.Parse(text).Root.Attribute(XNamespace.Xml + "lang").Value;
    }`);
  const xml = '<svg xmlns="urn:one" xmlns:s="urn:one" xml:lang="de"><circle l:id="old" id="1" xmlns:l="urn:labels"/>' +
    '<g xmlns:s="urn:two" xmlns=""><circle/><s:circle/></g><s:circle/><circle/></svg>';
  assert.equal(script.invoke('Count',xml,'urn:one'),3);
  assert.equal(script.invoke('Count',xml,'urn:two'),1);
  assert.equal(script.invoke('Count',xml,''),1);
  assert.equal(script.invoke('Language',xml),'de');
  assert.equal(script.invoke('Edit',xml),xml.replace('"old"','"urn:one-1"'));
  for (const malformed of [
    '<a:circle/>','<circle p:id="1"/>','<circle xmlns:xml="invalid"/>',
    '<circle a:id="1" b:id="2" xmlns:a="urn:a" xmlns:b="urn:a"/>',
  ]) assert.throws(()=>script.invoke('Count',malformed,''),/XML/);
});
