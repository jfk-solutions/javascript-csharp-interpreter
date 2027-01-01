const examples = [
  {
    title: 'Telemetry · LINQ',
    file: 'Telemetry.cs',
    source: `using System;
using System.Linq;

int[] readings = [64, 72, 81, 76, 93, 88];
var alerts = readings
    .Where(temp => temp >= 80)
    .OrderByDescending(temp => temp);

Console.WriteLine($"Peak: {readings.Max()} °C");
foreach (var temp in alerts)
    Console.WriteLine($"Alert at {temp} °C");`
  },
  {
    title: 'Records and with',
    file: 'Records.cs',
    source: `using System;

record Motor(string Name, int Rpm);

class Program
{
    static void Main()
    {
        var idle = new Motor("Mixer", 600);
        var running = idle with { Rpm = 1450 };

        Console.WriteLine($"{idle.Name} speed");
        Console.WriteLine($"Idle: {idle.Rpm} rpm");
        Console.WriteLine($"Run:  {running.Rpm} rpm");
    }
}`
  },
  {
    title: 'Pattern matching',
    file: 'Pressure.cs',
    source: `using System;

class Pressure
{
    static string State(int bar) => bar switch
    {
        < 0 => "Sensor fault",
        >= 8 => "Open relief valve",
        >= 5 => "Check pressure",
        _ => "Normal"
    };

    public void Run()
    {
        int[] values = [3, 5, 9, -1];
        foreach (var bar in values)
            Console.WriteLine($"{bar} bar: {State(bar)}");
    }
}`
  },
  {
    title: 'Async and await',
    file: 'Startup.cs',
    source: `using System;
using System.Threading.Tasks;

class Program
{
    static async Task Main(string[] args)
    {
        Console.WriteLine("Starting line...");
        for (int step = 1; step <= 3; step++)
        {
            await Task.Delay(350);
            Console.WriteLine($"Stage {step} ready");
        }
        Console.WriteLine("All systems ready.");
    }
}`
  },
  {
    title: 'Top-level statements',
    file: 'Shift.cs',
    source: `using System;

string[] stations = ["Press", "Weld", "Paint"];
int[] counts = [32, 29, 27];
int total = 0;

for (int i = 0; i < stations.Length; i++)
{
    total += counts[i];
    Console.WriteLine($"{stations[i]}: {counts[i]} parts");
}

Console.WriteLine($"Shift total: {total} parts");`
  },
  {
    title: '64-bit counters',
    file: 'Counters.cs',
    source: `using System;

ulong count = 9_007_199_254_740_992UL;
Console.WriteLine($"Before: {count}");
count++;
Console.WriteLine($"After:  {count}");
Console.WriteLine($"Hex:    {count:X16}");

ulong limit = ulong.MaxValue;
try { checked { limit++; } }
catch (OverflowException)
{
    Console.WriteLine("Counter overflow detected");
}`
  },
  {
    title: 'Decimal rounding',
    file: 'BatchCost.cs',
    source: `using System;

int parts = 25;
decimal unitPrice = 0.125m;
decimal exact = parts * unitPrice;

// Rounding each part can change the total.
decimal perPart = parts * decimal.Round(unitPrice, 2);
decimal toEven = decimal.Round(exact, 2);
decimal away = decimal.Round(exact, 2,
    MidpointRounding.AwayFromZero);

Console.WriteLine($"{parts} parts at {unitPrice:F3} USD each");
Console.WriteLine($"Exact cost: {exact:F3} USD");
Console.WriteLine($"Round each part: {perPart:F2} USD");
Console.WriteLine($"Round batch to even: {toEven:F2} USD");
Console.WriteLine($"Round batch away from zero: {away:F2} USD");`
  },
  {
    title: 'Struct snapshots',
    file: 'Snapshots.cs',
    source: `using System;
using System.Collections.Generic;

record struct Reading(string Name, int Value);

class Program
{
    static void Save<T>(Queue<T> history, T item)
        where T : struct => history.Enqueue(item);

    static void Main()
    {
        var history = new Queue<Reading>();
        var current = new Reading("Oven", 180);
        Save(history, current);
        current.Value += 15;
        Save(history, current);

        // Each queued reading keeps its own value.
        current.Value = 210;
        while (history.TryDequeue(out var saved))
            Console.WriteLine($"{saved.Name} saved at {saved.Value} °C");
        Console.WriteLine($"Live reading: {current.Value} °C");
    }
}`
  },
  {
    title: 'Extension blocks',
    file: 'Lengths.cs',
    source: `using System;

record struct Length(int Millimeters);

static class LengthExtensions
{
    extension(Length length)
    {
        public static Length FromMeters(int m) => new(m * 1000);
        public decimal Meters => length.Millimeters / 1000m;
        public static Length operator +(Length a, Length b)
            => new(a.Millimeters + b.Millimeters);
    }

    extension(ref Length piece)
    {
        public void Trim(int mm) => piece.Millimeters -= mm;
    }
}

class Program
{
    static void Main()
    {
        var pieces = new Length[] { Length.FromMeters(2), new Length(750) };
        pieces[0].Trim(25);
        var total = pieces[0] + pieces[1];
        Console.WriteLine($"First piece: {pieces[0].Millimeters} mm");
        Console.WriteLine($"Combined length: {total.Meters:F3} m");
    }
}`
  },
  {
    title: 'LINQ query syntax',
    file: 'Restock.cs',
    source: `using System;
using System.Linq;

var bins = new[]
{
    new { Part = "Nuts",    Stock = 18, Min = 30 },
    new { Part = "Washers", Stock = 42, Min = 40 },
    new { Part = "Clips",   Stock = 16, Min = 20 },
    new { Part = "Bolts",   Stock = 28, Min = 40 }
};

var restock =
    from bin in bins
    let needed = bin.Min - bin.Stock
    where needed > 0
    orderby needed descending, bin.Part
    select $"{bin.Part}: order {needed}";

Console.WriteLine("Parts below minimum stock");
foreach (var line in restock)
    Console.WriteLine(line);`
  },
  {
    title: 'Multiple files',
    files: [
      {
        path: 'Program.cs',
        source: `using System;
using Production;

// Open Shift.cs to edit how remaining work is calculated.
var shift = new Shift("Packing", 480);
shift.Add(155);
shift.Add(210);

Console.WriteLine(shift.Station);
Console.WriteLine($"Completed: {shift.Completed} units");
Console.WriteLine($"Remaining: {shift.Remaining} units");`
      },
      {
        path: 'Shift.cs',
        source: `using System;

namespace Production;

public class Shift(string station, int target)
{
    public string Station => station;
    public int Completed { get; private set; }
    public int Remaining => Math.Max(0, target - Completed);

    public void Add(int units) => Completed += units;
}`
      }
    ]
  },
  {
    title: 'Delivery schedule',
    file: 'Deliveries.cs',
    source: `using System;
using System.Linq;
using System.Threading;

var date = new DateOnly(2028, 2, 28);
var cutoff = new TimeOnly(15, 30);
string[] parcels = ["A1", "B4", "C7", "D2", "E9"];

foreach (var batch in parcels.Chunk(2))
{
    var labels = string.Join(", ", batch);
    Console.WriteLine($"{date:yyyy-MM-dd}  {cutoff:HH:mm}   {labels}");
    date = date.AddDays(1);
    Thread.Sleep(150);
}`
  },
  {
    title: 'Log histogram',
    file: 'Histogram.cs',
    source: `using System;
using System.Linq;
using System.Text.RegularExpressions;

string[] lines = [
    "09:15 INFO   Started", "09:17 WARN   Late reply",
    "09:18 INFO   Retrying", "09:20 ERROR  Timeout",
    "09:21 WARN   Reconnecting", "09:22 INFO   Connected"
];

var levels = from line in lines
             let match = Regex.Match(line, "(?<level>[A-Z]+) ")
             where match.Success
             select match.Groups["level"].Value;

foreach (var (level, count) in levels.CountBy(s => s))
    Console.WriteLine($"{level,-6} {new string('█', count)} {count}");`
  },
  {
    title: 'Binary round trip',
    file: 'Packet.cs',
    source: `using System;
using System.IO;
using System.Text;

using var buffer = new MemoryStream();
using (var writer = new BinaryWriter(buffer, Encoding.UTF8, true))
{
    writer.Write((ushort)42);
    writer.Write("Oslo");
    writer.Write(18.75m);
}

Console.WriteLine($"{buffer.Length} bytes");
buffer.Position = 0;
using var reader = new BinaryReader(buffer);
var id = reader.ReadUInt16();
var city = reader.ReadString();
var temp = reader.ReadDecimal();
Console.WriteLine($"#{id}  {city}  {temp} °C");`
  },
  {
    title: 'XML inventory',
    file: 'Inventory.cs',
    source: `using System;
using System.IO;
using System.Linq;
using System.Xml.Serialization;

const string xml = """
    <stock>
      <item qty="8">Pencil</item>
      <item qty="4">Notebook</item>
    </stock>
    """;

using var reader = new StringReader(xml);
var serializer = new XmlSerializer(typeof(Stock));
var stock = (Stock)serializer.Deserialize(reader);
foreach (var item in stock.Items)
    Console.WriteLine($"{item.Name,-10} {item.Quantity}");
Console.WriteLine($"Total: {stock.Items.Sum(x => x.Quantity)}");

[XmlRoot("stock")]
public class Stock {
    [XmlElement("item")] public Item[] Items;
}

public class Item {
    [XmlAttribute("qty")] public int Quantity;
    [XmlText] public string Name;
}`
  },
  {
    title: 'Inline arrays · shared memory',
    file: 'Channels.cs',
    source: `using System;
using System.Runtime.CompilerServices;

Channels live = default;
for (int i = 0; i < 4; i++)
    live[i] = (i + 1) * 10;

var snapshot = live;
Span<int> middle = live[1..3];
foreach (ref int value in middle)
    value += 5;

Console.WriteLine("Channel   Before   After");
for (int i = 0; i < 4; i++)
    Console.WriteLine($"{i + 1,7} {snapshot[i],8} {live[i],7}");

[InlineArray(4)]
struct Channels { private int first; }`
  },
  {
    title: 'Zip · compare two runs',
    file: 'Compare.cs',
    source: `using System;
using System.Linq;
using System.Collections.Generic;

int[] before = [12, 31, 26, 44];
int[] after  = [12, 28, 27, 38];

var changes = new SortedSet<int>();
foreach (var (oldTime, newTime) in before.Zip(after))
    changes.Add(newTime - oldTime);

Console.WriteLine($"Identical: {before.SequenceEqual(after)}");
Console.WriteLine("Changes in milliseconds");
foreach (var change in changes)
    Console.WriteLine($"{change,4} ms");`
  },
  {
    title: 'Spans · trim a waveform',
    file: 'Waveform.cs',
    source: `using System;

int[] samples = [0, 0, 2, 5, 9, 4, 1, 0];
Span<int> signal = samples;
var clip = signal[2..^1];
int[] snapshot = clip.ToArray();

// Edit the view. The snapshot keeps the original peaks.
for (int i = 0; i < clip.Length; i++)
    if (clip[i] > 4) clip[i] = 4;

Console.WriteLine("Original   Limited");
for (int i = 0; i < clip.Length; i++)
{
    var before = new string('█', snapshot[i]);
    var after = new string('█', clip[i]);
    Console.WriteLine($"{before,-11}{after}");
}
Console.WriteLine($"Peak in source array = {samples[4]}");`
  },
  {
    title: 'Expression trees · inspect a formula',
    file: 'Formula.cs',
    source: `using System;
using System.Linq.Expressions;

Expression<Func<int, int>> formula = x => x * 3 + 2;
var sum = (BinaryExpression)formula.Body;

Console.WriteLine(formula.ToString());
Console.WriteLine($"Root   {sum.NodeType.ToString()}");
Console.WriteLine($"Left   {sum.Left.NodeType.ToString()}");
Console.WriteLine($"Right  {sum.Right.NodeType.ToString()}");

var calculate = formula.Compile();
for (int x = 0; x < 5; x++)
    Console.WriteLine($"f({x}) = {calculate(x),2}");`
  },
  {
    title: 'Expression trees · build a price rule',
    file: 'PriceRule.cs',
    source: `using System;
using System.Linq.Expressions;

// Give the first three seats free, then charge per seat.
var seats = Expression.Parameter(typeof(int), "seats");
var free = Expression.Constant(3);
var rate = Expression.Constant(8);
var charge = Expression.Multiply(
    Expression.Subtract(seats, free), rate);
var price = Expression.Condition(
    Expression.GreaterThan(seats, free),
    charge, Expression.Constant(0));

var rule = Expression.Lambda<Func<int, int>>(price, seats);
var quote = rule.Compile();
Console.WriteLine(rule.ToString());
foreach (int count in new[] { 2, 3, 5, 10 })
    Console.WriteLine($"{count,2} seats   {quote(count),3} EUR");`
  },
  {
    title: 'Expression trees · rewrite a rate',
    file: 'RateChange.cs',
    source: `using System;
using System.Linq.Expressions;

int fee = 2;
Expression<Func<int, int>> price = hours => Math.Max(1, hours) * 3 + fee;
var revised = (Expression<Func<int, int>>)new ChangeRate().Visit(price);
var before = price.Compile();
var after = revised.Compile();

// Both rules see the current fee. Only the hourly rate changes.
fee = 4;
Console.WriteLine("Hours    Before    After");
foreach (int hours in new[] { 0, 1, 4, 8, 24 })
    Console.WriteLine($"{hours,5}    {before(hours),6}    {after(hours),5}");

class ChangeRate : ExpressionVisitor
{
    protected override Expression VisitConstant(ConstantExpression node)
        => node.Value is int n && n == 3
            ? Expression.Constant(5)
            : base.VisitConstant(node);
}`
  },
  {
    title: 'Expression trees · build an object factory',
    file: 'Factory.cs',
    source: `using System;
using System.Linq.Expressions;

// Choose the constructor and bind the property once.
var product = typeof(Product);
var id = Expression.Parameter(typeof(int), "id");
var ctor = product.GetConstructor(new[] { typeof(int) });
var create = Expression.New(ctor!, id);
var cost = Expression.Multiply(id, Expression.Constant(12));
var price = Expression.Bind(product.GetProperty("Price")!, cost);
var body = Expression.MemberInit(create, price);
var factory = Expression.Lambda<Func<int, Product>>(body, id).Compile();

Console.WriteLine(body.ToString());
foreach (int number in new[] { 1, 3, 5 })
{
    var item = factory(number);
    Console.WriteLine($"Item {item.Id}   {item.Price,3} EUR");
}

class Product
{
    public int Id { get; }
    public int Price { get; set; }
    public Product(int id) { Id = id; }
}`
  },
  {
    title: 'Virtual files · publish a report',
    file: 'Report.cs',
    source: `using System;
using System.IO;

// The playground gives each run a fresh file tree in memory.
Directory.CreateDirectory("/reports");
using var watch = new FileSystemWatcher("/reports");
watch.Created += (s, e) => Console.WriteLine($"Created   {e.Name}");
watch.Renamed += (s, e) => Console.WriteLine($"Renamed   {e.OldName} → {e.Name}");
watch.Deleted += (s, e) => Console.WriteLine($"Deleted   {e.Name}");
watch.EnableRaisingEvents = true;

using (var writer = new StreamWriter("/reports/draft.tmp"))
{
    writer.WriteLine("City,Orders");
    writer.WriteLine("Oslo,24");
    writer.WriteLine("Berlin,37");
}
File.Move("/reports/draft.tmp", "/reports/orders.csv");
File.Copy("/reports/orders.csv", "/reports/archive.csv");
File.Delete("/reports/orders.csv");

Console.WriteLine();
Console.Write(File.ReadAllText("/reports/archive.csv"));`
  },
  {
    title: 'Network values · inspect a simulated message',
    file: 'Message.cs',
    source: `using System;
using System.Net;
using System.Net.WebSockets;

// Model two fragments without opening a connection.
var endpoint = IPEndPoint.Parse("[::1]:8080");
var buffer = WebSocket.CreateServerBuffer(256);
var parts = new[] {
    new WebSocketReceiveResult(128, WebSocketMessageType.Text, false),
    new WebSocketReceiveResult(37, WebSocketMessageType.Text, true)
};

Console.WriteLine(endpoint.ToString());
int total = 0;
foreach (var part in parts)
{
    total += part.Count;
    Console.WriteLine($"{part.Count} bytes received");
    if (part.EndOfMessage)
        Console.WriteLine($"Complete · {total} of {buffer.Count} bytes");
}`
  },
  {
    title: 'Struct layouts · find the padding',
    file: 'Layout.cs',
    source: `using System;
using System.Runtime.InteropServices;

int normal = Marshal.SizeOf<Reading>();
int packed = Marshal.SizeOf<PackedReading>();
Console.WriteLine($"Default layout   {normal} bytes");
Console.WriteLine($"Packed layout    {packed} bytes");
Console.WriteLine($"Padding saved    {normal - packed} bytes");
Console.WriteLine();
Console.WriteLine("Where does Value start?");
Console.WriteLine($"Default   byte {Marshal.OffsetOf<Reading>("Value").ToInt32()}");
Console.WriteLine($"Packed    byte {Marshal.OffsetOf<PackedReading>("Value").ToInt32()}");

struct Reading {
    public byte Tag;
    public int Value;
}

// Try setting Pack to 2 or 4.
[StructLayout(LayoutKind.Sequential, Pack = 1)]
struct PackedReading {
    public byte Tag;
    public int Value;
}`
  },
  {
    title: 'Virtual WebSocket · send and receive',
    file: 'Echo.cs',
    source: `using System;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Threading;

// The playground sends one greeting and echoes the reply in memory.
using var listener = new HttpListener();
listener.Prefixes.Add("http://demo.invalid/echo/");
listener.Start();

var request = await listener.GetContextAsync();
var connection = await request.AcceptWebSocketAsync(null);
using var socket = connection.WebSocket;
Console.WriteLine($"Connected to {connection.RequestUri.AbsolutePath}");

var token = CancellationToken.None;
var buffer = WebSocket.CreateServerBuffer(512);
var first = await socket.ReceiveAsync(buffer, token);
string greeting = Encoding.UTF8.GetString(buffer.Array, 0, first.Count);
Console.WriteLine($"Received   {greeting}");

var reply = Encoding.UTF8.GetBytes(greeting.ToUpperInvariant());
await socket.SendAsync(new ArraySegment<byte>(reply),
    WebSocketMessageType.Text, true, token);
var echo = await socket.ReceiveAsync(buffer, token);
Console.WriteLine($"Echo       {Encoding.UTF8.GetString(buffer.Array, 0, echo.Count)}");

await socket.ReceiveAsync(buffer, token);
await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "done", token);
Console.WriteLine($"{socket.State} · {socket.CloseStatusDescription}");`
  },
  {
    title: 'CIL · build and run a dynamic method',
    file: 'Emit.cs',
    source: `using System;
using System.Reflection.Emit;

// Build a reusable function from four stack instructions.
var method = new DynamicMethod("Add", typeof(int),
    new[] { typeof(int), typeof(int) });
var il = method.GetILGenerator();
il.Emit(OpCodes.Ldarg_0);
il.Emit(OpCodes.Ldarg_1);
il.Emit(OpCodes.Add);
il.Emit(OpCodes.Ret);

var add = (Func<int,int,int>)method.CreateDelegate(
    typeof(Func<int,int,int>));

Console.WriteLine($"10 + 20 = {add(10, 20)}");
Console.WriteLine($"-7 + 12 = {add(-7, 12)}");

// Call a CLR method from a second instruction stream.
var root = new DynamicMethod("Root", typeof(double),
    new[] { typeof(double) });
var gen = root.GetILGenerator();
gen.Emit(OpCodes.Ldarg_0);
gen.Emit(OpCodes.Call, typeof(Math).GetMethod("Sqrt",
    new[] { typeof(double) })!);
gen.Emit(OpCodes.Ret);
var sqrt = (Func<double,double>)root.CreateDelegate(
    typeof(Func<double,double>));
Console.WriteLine($"sqrt(144) = {sqrt(144)}");`
  },
  {
    title: 'Binary data · pack, zip and restore',
    file: 'Reading.cs',
    source: `using System;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;

// Pack a measurement into seven bytes.
var sample = new Reading { Channel = 3, Count = 513, Value = 1.5f };
var bytes = new byte[Marshal.SizeOf(sample)];
var ptr = Marshal.AllocHGlobal(bytes.Length);
try
{
    Marshal.StructureToPtr(sample, ptr, false);
    Marshal.Copy(ptr, bytes, 0, bytes.Length);
}
finally { Marshal.FreeHGlobal(ptr); }

Console.WriteLine($"Packed   {Convert.ToHexString(bytes)}");

// The playground keeps every file in session memory.
File.WriteAllBytes("raw.bin", bytes);
using (var zip = ZipFile.Open("log.zip", ZipArchiveMode.Create))
    zip.CreateEntryFromFile("raw.bin", "sample.bin");

ZipFile.ExtractToDirectory("log.zip", "out");
var raw = File.ReadAllBytes("out/sample.bin");
var pin = GCHandle.Alloc(raw, GCHandleType.Pinned);
try
{
    var copy = Marshal.PtrToStructure<Reading>(pin.AddrOfPinnedObject());
    Console.WriteLine($"Channel  {copy.Channel}");
    Console.WriteLine($"Samples  {copy.Count}");
    Console.WriteLine($"Value    {copy.Value}");
}
finally { pin.Free(); }

[StructLayout(LayoutKind.Sequential, Pack = 1)]
struct Reading
{
    public byte Channel;
    public ushort Count;
    public float Value;
}`
  },
  {
    title: 'Binary packets · byte order and flags',
    file: 'ChannelFlags.cs',
    source: `using System;
using System.Buffers;
using System.Buffers.Binary;
using System.Numerics;

// Two bytes for a sequence number, four bytes for channel flags.
var pool = ArrayPool<byte>.Shared;
byte[] buffer = pool.Rent(6);
try
{
    Span<byte> packet = buffer.AsSpan(0, 6);
    BinaryPrimitives.WriteUInt16BigEndian(packet, 513);
    BinaryPrimitives.WriteUInt32LittleEndian(packet[2..], 0b1011u);

    ushort sequence = BinaryPrimitives.ReadUInt16BigEndian(packet);
    uint flags = BinaryPrimitives.ReadUInt32LittleEndian(packet[2..]);
    Console.WriteLine($"Packet    {Convert.ToHexString(packet.ToArray())}");
    Console.WriteLine($"Sequence  {sequence}");
    Console.WriteLine($"Active    {BitOperations.PopCount(flags)} channels");
}
finally
{
    pool.Return(buffer, clearArray: true);
}`
  },
  {
    title: 'SHA-2 · text and stream digests',
    file: 'Digest.cs',
    source: `using System;
using System.IO;
using System.Text;
using System.Security.Cryptography;

byte[] data = Encoding.UTF8.GetBytes("Hello, world!");
byte[] digest = SHA256.HashData(data);

using var stream = new MemoryStream(data);
using var algorithm = SHA256.Create();
byte[] fromStream = algorithm.ComputeHash(stream);

Console.WriteLine(Convert.ToHexString(digest));
Console.WriteLine($"Bytes read    {stream.Position}");
Console.WriteLine($"Same digest   {Convert.ToHexString(fromStream) == Convert.ToHexString(digest)}");`
  },
  {
    title: 'Interactive console',
    file: 'Greeting.cs',
    source: `using System;

Console.Write("What is your name? ");
string? name = Console.ReadLine();

if (name == null)
    Console.WriteLine("End of input. Goodbye!");
else if (name == "")
    Console.WriteLine("Hello, guest!");
else
    Console.WriteLine($"Hello, {name}!");`
  }
];

async function loadEditor(container) {
  const [monaco, csharp, {default: EditorWorker}] = await Promise.all([
    import('monaco-editor/esm/vs/editor/editor.api.js'),
    import('monaco-editor/esm/vs/basic-languages/csharp/csharp.js'),
    import('monaco-editor/esm/vs/editor/editor.worker.js?worker')
  ]);
  self.MonacoEnvironment = {getWorker:() => new EditorWorker()};
  monaco.languages.register({id:'csharp',extensions:['.cs']});
  monaco.languages.setLanguageConfiguration('csharp',csharp.conf);
  monaco.languages.setMonarchTokensProvider('csharp',csharp.language);
  monaco.editor.defineTheme('ember',{
    base:'vs-dark',inherit:true,
    rules:[
      {token:'keyword',foreground:'FF925C'},
      {token:'type',foreground:'FFD38E'},
      {token:'identifier',foreground:'EDE2D5'},
      {token:'string',foreground:'D4DA97'},
      {token:'number',foreground:'FFB686'},
      {token:'delimiter',foreground:'B9ACA4'},
      {token:'operator',foreground:'F9A374'},
      {token:'comment',foreground:'98918B',fontStyle:'italic'}
    ],
    colors:{
      'editor.background':'#151515',
      'editor.foreground':'#F3EEE8',
      'editorLineNumber.foreground':'#77716B',
      'editorLineNumber.activeForeground':'#FF935F',
      'editorCursor.foreground':'#FF935F',
      'editor.lineHighlightBackground':'#1C1B1A',
      'editor.selectionBackground':'#69402E',
      'editor.inactiveSelectionBackground':'#473329',
      'editorIndentGuide.background1':'#302E2D',
      'editorIndentGuide.activeBackground1':'#635D58'
    }
  });
  container.replaceChildren();
  const editor = monaco.editor.create(container,{
    model:null,theme:'ember',
    ariaLabel:'C# code editor',automaticLayout:true,
    fontFamily:"'JetBrains Mono Variable', 'JetBrains Mono', Consolas, monospace",fontSize:14,lineHeight:23,
    fontLigatures:false,tabSize:4,insertSpaces:true,
    minimap:{enabled:false},stickyScroll:{enabled:false},
    padding:{top:16,bottom:16},lineNumbersMinChars:3,
    folding:false,glyphMargin:false,scrollBeyondLastLine:false,
    bracketPairColorization:{enabled:false},renderLineHighlight:'none',
    scrollbar:{alwaysConsumeMouseWheel:false,verticalScrollbarSize:9,horizontalScrollbarSize:9},
    wordWrap:'on',wrappingIndent:'indent',quickSuggestions:false
  });
  document.fonts?.ready.then(()=>monaco.editor.remeasureFonts());
  return {monaco,editor};
}

export async function initPlayground() {
  const byId = id => document.getElementById(id);
  const selector = byId('example'), editorHost = byId('editor');
  const output = byId('output'), status = byId('status'), filename = byId('filename');
  const runButton = byId('run'), stopButton = byId('stop');
  const input = byId('console-input'), line = byId('console-line'), eof = byId('console-eof');
  const reset = byId('reset'), copy = byId('copy');
  const files = byId('source-files');
  const drafts = examples.map(sample => ({
    files:(sample.files ?? [{path:sample.file,source:sample.source}]).map(file=>({...file})),
    selected:0
  }));
  let current = 0, active, worker, timeout, feedback;
  let replyPort, previousFocus, deadline, remaining;

  function state(kind,label) {
    status.dataset.state = kind;
    status.textContent = label;
    runButton.disabled = kind === 'loading' || kind === 'running';
    stopButton.disabled = kind !== 'running';
    for (const control of [selector,reset,copy]) control.disabled = kind === 'loading';
  }

  state('loading','Loading editor…');
  selector.replaceChildren(...examples.map(({title},i) => new Option(title,String(i))));
  let editor, monaco;
  try {
    ({editor,monaco} = await loadEditor(editorHost));
  } catch (error) {
    state('error','Editor unavailable');
    for (const control of [selector,reset,copy,runButton]) control.disabled = true;
    output.textContent = 'Could not load the code editor. Reload the page to try again.';
    console.error(error);
    return;
  }

  // Each source owns its undo history and cursor. Changing tabs does not
  // cancel a running program or implicitly execute an edited draft.
  function openFile(index) {
    const draft = drafts[current];
    if (active) active.view = editor.saveViewState();
    draft.selected = index;
    active = draft.files[index];
    active.model ??= monaco.editor.createModel(active.source,'csharp',
      monaco.Uri.parse('inmemory://playground/' + current + '/' + active.path));
    editor.setModel(active.model);
    if (active.view) editor.restoreViewState(active.view);
    editor.updateOptions({ariaLabel:'C# code editor, ' + active.path});
    copy.title = 'Copy ' + active.path;
    for (const [i,button] of [...files.children].entries()) {
      button.setAttribute('aria-pressed',String(i === index));
    }
  }
  function clearMarkers() {
    for (const file of drafts[current].files) {
      if (file.model) monaco.editor.setModelMarkers(file.model,'runner',[]);
    }
  }
  function text(file) {
    return file.model?.getValue() ?? file.source;
  }
  function closeInput() {
    if (!replyPort) return;
    const restore = input.contains(document.activeElement);
    replyPort.close();
    replyPort = undefined;
    input.hidden = true;
    line.value = '';
    if (restore) previousFocus?.focus({preventScroll:true});
    previousFocus = undefined;
  }
  function finish(kind,label) {
    clearTimeout(timeout);
    worker?.terminate();
    worker = undefined;
    state(kind,label);
    closeInput();
  }
  function report(message,offset,path,location) {
    const index = drafts[current].files.findIndex(file=>file.path === path);
    if (index >= 0) openFile(index);
    if (location) {
      offset = active.model.getOffsetAt({lineNumber:location.line,column:location.column});
      message = [location.className,location.methodName].filter(Boolean).join('.') + ' · ' + message;
    }
    if (Number.isInteger(offset)) {
      const {model} = active;
      const {lineNumber,column} = model.getPositionAt(offset);
      const reason = message.replace(/ at offset \d+$/,'');
      monaco.editor.setModelMarkers(model,'runner',[{
        startLineNumber:lineNumber,endLineNumber:lineNumber,
        startColumn:column,endColumn:column+1,message:reason,severity:monaco.MarkerSeverity.Error
      }]);
      editor.revealLineInCenterIfOutsideViewport(lineNumber);
      message = 'Line ' + lineNumber + ', column ' + column + ': ' + reason;
    }
    if (index >= 0 && !message.includes(path)) message = path + ' · ' + message;
    output.append((output.textContent ? '\n' : '') + message);
    finish('error','Error');
  }
  const timeoutMessage = 'Execution stopped after 5 seconds.';
  function resume(milliseconds) {
    deadline = performance.now() + milliseconds;
    timeout = setTimeout(()=>report(timeoutMessage),milliseconds);
  }
  function answer(value) {
    if (!replyPort) return;
    replyPort.postMessage(value);
    closeInput();
    state('running','Running…');
    resume(remaining);
  }
  input.addEventListener('submit',event=>{
    event.preventDefault();
    answer(line.value);
  });
  eof.addEventListener('click',()=>answer(null));
  function run() {
    if (worker) return;
    clearMarkers();
    output.replaceChildren();
    state('running','Running…');
    try {
      const job = new Worker(new URL('./runner.worker.js',import.meta.url),{type:'module'});
      worker = job;
      job.onmessage = ({data,ports}) => {
        if (worker !== job) {
          ports[0]?.close();
          return;
        }
        if (data.kind === 'output') {
          output.append(data.text);
          output.scrollTop = output.scrollHeight;
        } else if (data.kind === 'input') {
          clearTimeout(timeout);
          replyPort = ports[0];
          // Only the time spent waiting for a person is outside the budget.
          remaining = deadline - performance.now();
          if (remaining <= 0) return report(timeoutMessage);
          previousFocus = document.activeElement;
          input.hidden = false;
          state('running','Waiting for input…');
          output.scrollTop = output.scrollHeight;
          line.focus();
        } else if (data.kind === 'done') {
          if (!output.textContent) output.textContent = 'No console output.';
          finish('success','Completed in ' + data.ms + ' ms');
        } else if (data.kind === 'error') report(data.message,data.offset,data.path,data.location);
      };
      job.onerror = event => {
        if (worker === job) report(event.message || 'The execution worker failed to load.');
      };
      resume(5000);
      const sources = drafts[current].files;
      job.postMessage(sources.length === 1 ? text(sources[0]) :
        sources.map(file=>({path:file.path,source:text(file)})));
    } catch (error) {
      report(error.message);
    }
  }

  function show(index) {
    finish('ready','Ready');
    current = index;
    const draft = drafts[current];
    const multi = draft.files.length > 1;
    files.hidden = !multi;
    filename.textContent = multi ? draft.files.length + ' files' : draft.files[0].path;
    reset.title = multi ? 'Reset all files' : 'Reset example';
    files.replaceChildren(...(multi ? draft.files.map(({path},i)=>{
      const button = document.createElement('button');
      button.textContent = path;
      button.setAttribute('aria-controls','editor');
      button.addEventListener('click',()=>openFile(i));
      return button;
    }) : []));
    openFile(draft.selected);
    output.replaceChildren();
    // Only the built-in samples run without an explicit user action.
    if (draft.files.every(file=>text(file) === file.source)) run();
    else state('ready','Ready');
  }

  editor.onDidChangeModelContent(() => {
    clearMarkers();
    finish('ready','Ready');
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter,run);
  runButton.addEventListener('click',run);
  stopButton.addEventListener('click',() => {
    finish('stopped','Stopped');
    if (!output.textContent) output.textContent = 'Execution stopped.';
  });
  selector.addEventListener('change',()=>show(Number(selector.value)));
  for (const link of document.querySelectorAll('#engine [data-sample]')) {
    const index = examples.findIndex(sample => sample.file === link.dataset.sample);
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      selector.value = String(index);
      show(index);
    });
  }
  reset.addEventListener('click',() => {
    finish('ready','Ready');
    editor.setModel(null);
    active = undefined;
    for (const file of drafts[current].files) {
      file.model?.dispose();
      file.model = file.view = undefined;
    }
    drafts[current].selected = 0;
    show(current);
  });

  const copyLabel = copy.querySelector('span:last-child') ?? copy;
  const original = copyLabel.textContent;
  copy.addEventListener('click',async () => {
    try {
      await navigator.clipboard.writeText(editor.getValue());
      copyLabel.textContent = 'Copied';
    } catch {
      editor.focus();
      editor.setSelection(active.model.getFullModelRange());
      copyLabel.textContent = 'Press Ctrl+C';
    }
    clearTimeout(feedback);
    feedback = setTimeout(()=>{ copyLabel.textContent = original; },1700);
  });
  show(0);
}
