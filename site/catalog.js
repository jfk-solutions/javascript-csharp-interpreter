// Member names describe the implemented subset, not every overload in .NET.
const type = (name, members, note = '') => ({name, members:members ? members.split(' ') : [], note});
const unavailable = (name, description, note, names) => ({
  name, description, note, unavailable:true,
  types:names.map(label => ({...type(label, '', note), unavailable:true})),
});

const scalar = 'Parse TryParse Equals ToString';
const integers = [
  ['Byte','byte'], ['SByte','sbyte'], ['Int16','short'], ['UInt16','ushort'],
  ['Int32','int'], ['UInt32','uint'], ['Int64','long'], ['UInt64','ulong'],
];
const arithmetic = 'PI E Tau Abs Min Max Clamp Round Floor Ceiling Truncate Sign Pow Sqrt Log Log10 Exp Sin Cos Tan Asin Acos Atan Atan2';
const exceptions = [
  'Exception', 'ArgumentException', 'ArgumentNullException', 'ArgumentOutOfRangeException',
  'FormatException', 'InvalidOperationException', 'NotImplementedException', 'NotSupportedException',
  'IndexOutOfRangeException', 'DivideByZeroException', 'OverflowException', 'NullReferenceException',
  'TimeoutException',
];

export const catalog = [
  {
    name:'System',
    description:'Core types available in both create() and createAsync(). Numbers use JavaScript precision.',
    types:[
      type('String', 'Empty IsNullOrEmpty IsNullOrWhiteSpace Equals Join Concat Format Length Contains StartsWith EndsWith Substring AsSpan ToCharArray IndexOf LastIndexOf Trim TrimStart TrimEnd ToLower ToUpper ToLowerInvariant ToUpperInvariant PadLeft PadRight Remove Replace Split ToString',
        'The string alias supports indexing and basic composite formatting. AsSpan returns a substring. Split accepts a single string separator.'),
      type('StringComparison', 'CurrentCulture CurrentCultureIgnoreCase InvariantCulture InvariantCultureIgnoreCase Ordinal OrdinalIgnoreCase',
        'Ignore-case modes compare uppercased strings. Culture-specific collation is unavailable.'),
      type('Console', 'Write WriteLine',
        'Pass a write callback to capture output. WriteLine adds a newline. By default output goes to console.log.'),
      type('Boolean', scalar, 'The bool parser accepts true and false regardless of case.'),
      type('Char', scalar + ' IsWhiteSpace IsDigit', 'A char is one UTF-16 code unit. IsDigit recognizes ASCII digits.'),
      ...integers.map(([name,alias]) => type(name, 'MinValue MaxValue ' + scalar,
        name.endsWith('64') ? 'The ' + alias + ' range is limited to JavaScript safe integers.' :
          'Use ' + alias + ' for the C# keyword. Parsing checks the range of decimal integers.')),
      type('Single', scalar + ' NaN PositiveInfinity NegativeInfinity IsNaN IsInfinity IsPositiveInfinity IsNegativeInfinity',
        'Parsing and conversion round to float precision. Arithmetic uses JavaScript numbers.'),
      type('Double', scalar + ' NaN PositiveInfinity NegativeInfinity IsNaN IsInfinity IsPositiveInfinity IsNegativeInfinity',
        'The double parser accepts decimal and exponential notation.'),
      type('Decimal', scalar, 'The decimal alias uses binary floating point. Exact decimal arithmetic is unavailable.'),
      type('Convert', 'ToString ToBoolean ToChar ToByte ToSByte ToInt16 ToUInt16 ToInt32 ToUInt32 ToInt64 ToUInt64 ToSingle ToDouble ToDecimal',
        'Integer conversions round numeric midpoints to even. Number parsing uses invariant formatting.'),
      type('Math', arithmetic, 'Round accepts 0 to 15 decimal places and rounds midpoints to even.'),
      type('MathF', arithmetic, 'Uses the same JavaScript precision as Math.'),
      type('Random', 'Next NextSingle NextDouble',
        'An optional seed produces a repeatable sequence that can differ from .NET.'),
      type('DateTime', 'Now UtcNow UnixEpoch Today Year Month Day DayOfWeek Hour Minute Second Millisecond Kind Date AddDays AddHours AddMinutes AddSeconds AddMilliseconds Equals ToString',
        'Dates use millisecond precision. Supported custom formats include yyyy/MM/dd HH:mm:ss and fff.'),
      type('DateTimeKind', 'Unspecified Utc Local'),
      type('TimeSpan', 'Zero Ticks FromDays FromHours FromMinutes FromSeconds FromMilliseconds Days Hours Minutes Seconds Milliseconds TotalDays TotalHours TotalMinutes TotalSeconds TotalMilliseconds',
        'Use the From methods to create a duration. Tick counts use JavaScript numbers.'),
      type('Guid', 'NewGuid Empty', 'Values are strings. NewGuid requires crypto.randomUUID in the host.'),
      type('Array', 'Empty Copy Length LongLength Rank GetLength GetValue SetValue',
        'Copy supports overlapping ranges of arrays with the same rank.'),
      type('Buffer', 'BlockCopy', 'Only byte arrays are supported.'),
      type('BitConverter', 'IsLittleEndian ToInt16 ToUInt16 ToInt32 ToUInt32',
        'Reads little-endian integers from a byte array at an optional offset.'),
      type('Object', '', 'new object() creates an empty object. Script classes also expose limited GetType metadata.'),
      ...exceptions.map(name => type(name, 'Name Message InnerException',
        'Script exceptions support a message and an optional inner exception. Execution limits bypass script catch blocks.')),
    ],
  },
  {
    name:'System.Collections.Generic',
    description:'Mutable lists, dictionaries and sets. Generic type arguments do not enforce element types at runtime.',
    types:[
      type('List<T>', 'Count Add AddRange Clear Contains IndexOf FindIndex Find Insert Remove RemoveAt ForEach ToArray',
        'Supports indexing. Find returns null when no element matches.'),
      type('Dictionary<TKey, TValue>', 'Count Add Clear ContainsKey Keys Values Remove TryGetValue',
        'Supports indexing. Keys and Values return snapshots. TryGetValue writes null for missing keys.'),
      type('HashSet<T>', 'Count Add Clear Contains Remove', 'Uses JavaScript Set equality. Custom comparers are unavailable.'),
    ],
  },
  {
    name:'System.Linq',
    description:'Sequence operations run eagerly and share the script execution budget.',
    types:[
      type('Enumerable', 'Empty Range Repeat Any All Count Contains First FirstOrDefault DefaultIfEmpty Where Select SelectMany Join GroupJoin OrderBy OrderByDescending ThenBy ThenByDescending OfType Cast GroupBy Skip Take Distinct Except Concat Sum Average Min Max ToList ToArray',
        'Call Empty, Range and Repeat on Enumerable. Call other methods on a sequence. Ordering requires scalar keys and aggregates require numeric values.'),
    ],
  },
  {
    name:'System.Text',
    description:'Build strings and convert between text and byte arrays in memory.',
    types:[
      type('StringBuilder', 'Length Append AppendLine AppendFormat Clear ToString',
        'AppendLine adds a line feed. The maximum length is 1,048,576 UTF-16 code units.'),
      type('Encoding', 'UTF8 ASCII GetBytes GetString',
        'Call GetBytes and GetString on Encoding.UTF8 or Encoding.ASCII. ASCII replaces unsupported characters with a question mark.'),
    ],
  },
  {
    name:'System.Text.Json',
    description:'Read and write JSON text for scalar values, arrays and script classes.',
    types:[
      type('JsonSerializer', 'Serialize Deserialize',
        'Serializes public properties. Deserialize<T> matches constructor parameters to property names. Custom converters and serializer options are unavailable.'),
      type('JsonException', 'Name Message', 'Catch this exception for malformed JSON or incompatible data.'),
    ],
  },
  {
    name:'System.Globalization',
    description:'An invariant provider for portable numeric conversions.',
    types:[
      type('CultureInfo', 'InvariantCulture Name DisplayName',
        'Only the invariant provider is exposed. Conversions ignore locale-specific settings.'),
    ],
  },
  {
    name:'System.Text.RegularExpressions',
    description:'Test text against a bounded pattern using Regex.IsMatch(input, pattern).',
    types:[
      type('Regex', 'IsMatch',
        'Supports anchors, groups, alternatives, character classes and repetition. No backreferences, lookarounds or options. Patterns are limited to 1,024 characters.'),
    ],
  },
  {
    name:'System.Threading.Tasks',
    description:'Cooperative asynchronous work uses promises and host timers on the current thread.',
    types:[
      type('Task', 'CompletedTask FromResult Delay Run WhenAll ConfigureAwait',
        'Run schedules a callback. ConfigureAwait returns the same task. Disposal cancels pending delays. Each script can have up to 64 timers.'),
    ],
  },
  {
    name:'System.Xml.Linq',
    description:'Inspect XML text in memory and edit existing attributes while preserving surrounding markup.',
    types:[
      type('XDocument', 'Parse Descendants ToString', 'Accepts XML text only. File loading, external entities and DTDs are unavailable.'),
      type('XElement', 'Name Attribute', 'Obtained from Descendants. Read Name.LocalName to ignore a namespace prefix.'),
      type('XName', 'LocalName', 'Exposed through the Name property of an element.'),
      type('XAttribute', 'Value SetValue', 'Updates an existing attribute and escapes markup characters in the new value.'),
    ],
  },
  unavailable('System.IO', 'Files and paths are outside the built-in runtime.',
    'Scripts cannot open local files or resolve host paths through this namespace.',
    ['File','Directory','Path','FileInfo','DirectoryInfo','DriveInfo','FileStream','MemoryStream','StreamReader','StreamWriter','BinaryReader']),
  unavailable('System.Net.Sockets', 'The runtime provides no socket access.',
    'TCP connections and network streams are unavailable.', ['TcpClient','NetworkStream']),
  unavailable('System.Reflection', 'Assembly inspection is unavailable.',
    'Scripts cannot load assemblies or inspect host members through reflection.', ['Assembly','MethodInfo','PropertyInfo']),
  unavailable('System.Diagnostics', 'The runtime provides no process controls.',
    'Scripts cannot launch operating system processes.', ['Process','ProcessStartInfo']),
  unavailable('System.Threading', 'Native threads and blocking waits are unavailable.',
    'Use System.Threading.Tasks for cooperative delays.', ['Thread','Monitor']),
  unavailable('System.Timers', 'The runtime provides no recurring timer class.',
    'Task.Delay schedules a single delay.', ['Timer']),
];

