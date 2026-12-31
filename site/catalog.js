// Each member name covers the implemented overloads of that member.
const type = (name, members, note = '') => ({name, members:members ? members.split(' ') : [], note});
const unavailable = (name, description, note, names) => ({
  name, description, note, unavailable:true,
  types:names.map(label => ({...type(label, '', note), unavailable:true})),
});

const scalar = 'Parse TryParse Equals ToString';
const comparisons = 'CurrentCulture CurrentCultureIgnoreCase InvariantCulture InvariantCultureIgnoreCase Ordinal OrdinalIgnoreCase';
const dictionaryMembers = 'Count Add Clear ContainsKey GetValueOrDefault Keys Values Remove TryGetValue';
const listMembers = 'Count Add AddRange AsReadOnly Clear Contains ConvertAll CopyTo Exists IndexOf FindIndex Find FindAll Insert Remove RemoveAt RemoveAll RemoveRange Sort TrueForAll ForEach ToArray';
const taskMembers = 'CompletedTask FromResult ConfigureAwait Result IsCompleted IsCompletedSuccessfully IsFaulted IsCanceled';
const integers = [
  ['Byte','byte'], ['SByte','sbyte'], ['Int16','short'], ['UInt16','ushort'],
  ['Int32','int'], ['UInt32','uint'], ['Int64','long'], ['UInt64','ulong'],
];
const arithmetic = 'PI E Tau Abs Min Max Clamp Round Floor Ceiling Truncate Sign Pow Sqrt Log Log10 Exp Sin Cos Tan Asin Acos Atan Atan2';
const exceptions = [
  'Exception', 'ArgumentException', 'ArgumentNullException', 'ArgumentOutOfRangeException',
  'FormatException', 'InvalidOperationException', 'NotImplementedException', 'NotSupportedException',
  'IndexOutOfRangeException', 'DivideByZeroException', 'OverflowException', 'NullReferenceException',
  'TimeoutException', 'SystemException', 'ArithmeticException', 'InvalidCastException',
  'InvalidProgramException', 'MemberAccessException', 'MissingMemberException', 'MissingMethodException',
  'ObjectDisposedException', 'PlatformNotSupportedException',
];

export const catalog = [
  {
    name:'System',
    description:'Core types available in both create() and createAsync(). Wide integers use BigInt when necessary.',
    types:[
      type('String', 'Empty IsNullOrEmpty IsNullOrWhiteSpace Equals Compare CompareOrdinal CompareTo Join Concat Format Length Contains StartsWith EndsWith Substring AsSpan ToCharArray IndexOf LastIndexOf Trim TrimStart TrimEnd ToLower ToUpper ToLowerInvariant ToUpperInvariant PadLeft PadRight Insert Remove Replace Split ToString',
        'The string alias supports indexing and basic composite formatting. AsSpan returns a substring. Split accepts a string or an array of separator characters.'),
      type('StringComparison', comparisons,
        'Ignore-case modes compare uppercased strings. Culture-specific collation is unavailable.'),
      type('StringComparer', comparisons + ' Compare Equals', 'Use a comparer such as OrdinalIgnoreCase for string keys.'),
      type('StringSplitOptions', 'None RemoveEmptyEntries TrimEntries',
        'Combine TrimEntries and RemoveEmptyEntries to drop whitespace-only fields.'),
      type('MemoryExtensions', 'AsSpan', 'AsSpan on a string returns a substring.'),
      type('Console', 'Write WriteLine Out Error',
        'Use the write callback for output and writeError for Console.Error. Both writers support Write and WriteLine.'),
      type('Environment', 'NewLine MachineName OSVersion',
        'The host can supply environment.machineName and environment.platform. Reading an unset machine name or platform raises an error.'),
      type('OperatingSystem', 'Platform', 'Access the configured platform through Environment.OSVersion.Platform.'),
      type('PlatformID', 'Win32S Win32Windows Win32NT WinCE Unix Xbox MacOSX Other'),
      type('Boolean', scalar, 'The bool parser accepts true and false regardless of case.'),
      type('Char', scalar + ' IsWhiteSpace IsDigit IsLetter IsLetterOrDigit', 'A char is one UTF-16 code unit. IsDigit checks the Unicode decimal digit category.'),
      ...integers.map(([name,alias]) => type(name, 'MinValue MaxValue ' + scalar,
        name.endsWith('64') ? 'The full ' + alias + ' range is supported. Values outside the safe integer range reach the host as bigint.' :
          'Use ' + alias + ' for the C# keyword. Parsing checks the range of decimal integers.')),
      type('Single', scalar + ' NaN PositiveInfinity NegativeInfinity IsNaN IsFinite IsInfinity IsPositiveInfinity IsNegativeInfinity',
        'Parsing and conversion round to float precision. Arithmetic uses JavaScript numbers.'),
      type('Double', scalar + ' NaN PositiveInfinity NegativeInfinity IsNaN IsFinite IsInfinity IsPositiveInfinity IsNegativeInfinity',
        'The double parser accepts decimal and exponential notation.'),
      type('Decimal', 'MinValue MaxValue One Zero MinusOne Parse TryParse GetBits IsNegative IsPositive Compare CompareTo Equals GetHashCode ToString Add Subtract Multiply Divide Remainder Negate Round Ceiling Floor Truncate Abs Sign Clamp Min Max ToSingle ToDouble ToByte ToSByte ToInt16 ToUInt16 ToInt32 ToUInt32 ToInt64 ToUInt64',
        'Use decimal literals such as 0.10m for exact base-10 values. A 96-bit coefficient and a scale of 0 to 28 preserve trailing zeros. Results round to fit or throw OverflowException. Parse and TryParse use invariant number syntax without exponents or custom styles.'),
      type('Convert', 'ToString ToBoolean ToChar ToByte ToSByte ToInt16 ToUInt16 ToInt32 ToUInt32 ToInt64 ToUInt64 ToSingle ToDouble ToDecimal ToBase64String FromBase64String ChangeType',
        'Convert.ToInt32 rounds to the nearest integer with ties to even. Decimal.ToInt32 truncates toward zero. Number parsing uses invariant formatting.'),
      type('Math', arithmetic,
        'Abs, Min, Max, Clamp, Sign, Round, Ceiling, Floor and Truncate accept decimal values. Round supports 0 to 28 places for decimal and 0 to 15 for double. The default midpoint rule is ToEven.'),
      type('MathF', arithmetic, 'Floating-point operations share the Math implementation and use double precision.'),
      type('MidpointRounding', 'ToEven AwayFromZero ToZero ToNegativeInfinity ToPositiveInfinity',
        'Pass a mode to Math.Round or Decimal.Round. ToEven and AwayFromZero choose how to break ties. The other modes direct rounding for every inexact result.'),
      type('Random', 'Shared Next NextSingle NextDouble',
        'An optional seed produces a repeatable sequence that can differ from .NET.'),
      type('DateTime', 'Now UtcNow UnixEpoch Today MinValue MaxValue DaysInMonth SpecifyKind Parse ParseExact TryParse TryParseExact Ticks Year Month Day DayOfWeek Hour Minute Second Millisecond Kind Date AddTicks AddMonths AddDays AddHours AddMinutes AddSeconds AddMilliseconds ToLocalTime ToUniversalTime Equals ToString',
        'Use O for round-trip formatting or a custom format such as yyyy/MM/dd HH:mm:ss.fff.'),
      type('DateTimeOffset', 'UtcNow Now FromUnixTimeMilliseconds FromUnixTimeSeconds DateTime UtcDateTime LocalDateTime ToUnixTimeMilliseconds ToUnixTimeSeconds'),
      type('TimeZoneInfo', 'Local Id ConvertTimeFromUtc', 'Local uses the host time zone.'),
      type('DateTimeKind', 'Unspecified Utc Local'),
      type('DayOfWeek', 'Sunday Monday Tuesday Wednesday Thursday Friday Saturday'),
      type('TimeSpan', 'Zero MinValue MaxValue Ticks Parse TryParse ToString FromTicks FromDays FromHours FromMinutes FromSeconds FromMilliseconds Days Hours Minutes Seconds Milliseconds TotalDays TotalHours TotalMinutes TotalSeconds TotalMilliseconds',
        'Use the From methods to create a duration. Tick counts preserve 100 ns precision.'),
      type('Guid', 'NewGuid Empty Parse TryParse ToString Equals', 'Values are strings. ToString("N") removes hyphens. NewGuid requires crypto.randomUUID in the host.'),
      type('Uri', 'TryCreate EscapeDataString IsWellFormedUriString OriginalString IsAbsoluteUri AbsoluteUri AbsolutePath Host HostNameType Scheme UserInfo Port IsDefaultPort Authority Query Fragment PathAndQuery ToString',
        'Parses URI text without network or file access. Host, scheme and path properties require an absolute URI.'),
      type('UriKind', 'RelativeOrAbsolute Absolute Relative'),
      type('UriHostNameType', 'Unknown Basic Dns IPv4 IPv6'),
      type('UriFormatException', 'Name Message'),
      type('Version', 'Parse TryParse Major Minor Build Revision CompareTo Equals ToString',
        'Use two to four nonnegative integers. Missing build and revision numbers have the value -1.'),
      type('Array', 'Empty Copy Resize Exists IndexOf ConvertAll Clone Length LongLength Rank GetLength GetValue SetValue',
        'Copy supports overlapping ranges of arrays with the same rank.'),
      type('ArraySegment<T>', 'Array Offset Count GetEnumerator', 'Enumerates a range of the original array.'),
      type('Buffer', 'BlockCopy', 'Only byte arrays are supported.'),
      type('BitConverter', 'IsLittleEndian GetBytes ToBoolean ToInt16 ToUInt16 ToInt32 ToUInt32 ToInt64 ToUInt64 ToDouble ToSingle',
        'Reads and writes little-endian values. Reads accept an optional byte offset.'),
      type('Object', 'GetType Equals ReferenceEquals', 'GetType describes a script or runtime type. Primitive boxing has partial support.'),
      type('Type', 'GetTypeCode Name FullName Namespace Assembly BaseType DeclaringType IsArray IsEnum IsPrimitive IsValueType IsInterface IsClass IsGenericType IsConstructedGenericType IsGenericTypeDefinition IsGenericParameter ContainsGenericParameters GenericParameterPosition GenericTypeArguments GenericTypeParameters GetGenericArguments GetGenericTypeDefinition MakeGenericType GetTypeInfo AsType GetElementType GetArrayRank GetField GetFields GetProperty GetProperties GetEnumNames GetEnumValues GetEnumName IsEnumDefined ToString Equals',
        'Use typeof(T) or GetType() to inspect a type. Host object members are outside the metadata model.'),
      type('Enum', 'IsDefined GetName GetNames GetValues GetUnderlyingType Parse TryParse HasFlag ToString',
        'Script enums support numeric values, named values and comma-separated flags.'),
      type('TypeCode', 'Empty Object DBNull Boolean Char SByte Byte Int16 UInt16 Int32 UInt32 Int64 UInt64 Single Double Decimal DateTime String'),
      ...exceptions.map(name => type(name, 'Name Message InnerException StackTrace GetBaseException ToString' +
        (name.startsWith('Argument') ? ' ParamName' : ''),
        'StackTrace records script method names. Execution limits bypass script catch blocks.')),
    ],
  },
  {
    name:'System.Collections',
    description:'A resizable list of untyped values.',
    types:[
      type('ArrayList', listMembers, 'Add returns the index of the inserted item.'),
    ],
  },
  {
    name:'System.Collections.Generic',
    description:'Collections and iterator interfaces. Generic type arguments do not enforce element types at runtime.',
    types:[
      type('List<T>', listMembers,
        'Supports indexing. Find returns null when no element matches.'),
      type('Dictionary<TKey, TValue>', dictionaryMembers,
        'Supports indexing and string comparers. Keys and Values return snapshots.'),
      type('CollectionExtensions', 'GetValueOrDefault'),
      type('SortedList<TKey, TValue>', dictionaryMembers, 'Enumerates entries in key order.'),
      type('KeyValuePair<TKey, TValue>', 'Key Value'),
      type('HashSet<T>', 'Count Add Clear Contains Remove CopyTo ExceptWith IntersectWith'),
      type('Stack<T>', 'Count Push Peek Pop Clear CopyTo ToArray GetEnumerator', 'Enumeration starts at the top of the stack.'),
      type('Queue<T>', 'Count Enqueue Dequeue Peek TryDequeue TryPeek ToArray Clear GetEnumerator', 'Reading or enumerating a struct returns a copy.'),
      type('IEnumerable<T>', 'GetEnumerator', 'Script iterators and deferred queries start work when enumerated.'),
      type('IEnumerator<T>', 'Current MoveNext Dispose', 'Dispose closes a suspended script iterator and runs its cleanup blocks.'),
      type('IAsyncEnumerable<T>', 'GetAsyncEnumerator', 'Use await foreach to consume an asynchronous script iterator.'),
      type('IAsyncEnumerator<T>', 'Current MoveNextAsync DisposeAsync'),
    ],
  },
  {
    name:'System.Collections.Concurrent',
    description:'Operations run on the interpreter thread. These collections do not share data across workers.',
    types:[
      type('ConcurrentDictionary<TKey, TValue>', dictionaryMembers + ' TryAdd TryRemove'),
      type('ConcurrentQueue<T>', 'Enqueue TryDequeue TryPeek Count ToArray Clear GetEnumerator'),
      type('BlockingCollection<T>', 'Add TryTake Count GetEnumerator', 'The collection is unbounded. TryTake returns immediately.'),
    ],
  },
  {
    name:'System.Collections.Immutable',
    description:'Create read-only dictionaries from sequences of key-value pairs.',
    types:[
      type('ImmutableDictionary', 'CreateRange ToImmutableDictionary GetValueOrDefault'),
      type('ImmutableDictionary<TKey, TValue>', 'Count Keys Values ContainsKey TryGetValue GetValueOrDefault GetEnumerator',
        'The indexer supports reads only.'),
    ],
  },
  {
    name:'System.Collections.Specialized',
    description:'Store several string values under a case-insensitive key.',
    types:[
      type('NameValueCollection', 'Add Set Get GetValues AllKeys Remove Clear Count GetEnumerator',
        'Get and the indexer join values with commas. GetValues returns an array.'),
    ],
  },
  {
    name:'System.Linq',
    description:'Queries such as Where and Select run when enumerated. ToList and ToArray collect the results immediately.',
    types:[
      type('Enumerable', 'Empty Range Repeat Any All Count Contains First FirstOrDefault Last LastOrDefault Single SingleOrDefault ElementAt ElementAtOrDefault DefaultIfEmpty Where Select SelectMany Join GroupJoin OrderBy OrderByDescending ThenBy ThenByDescending OfType Cast GroupBy Skip Take Distinct Except Union Intersect Concat Aggregate Sum Average Min Max ToDictionary ToList ToArray',
        'Use Enumerable.Range to generate integers. Other operators such as Where work as static methods and as extensions on sequences.'),
    ],
  },
  {
    name:'System.Text',
    description:'Build strings and convert between text and byte arrays in memory.',
    types:[
      type('StringBuilder', 'Length Append AppendLine AppendFormat Insert Remove Clear ToString',
        'AppendLine uses Environment.NewLine. The maximum length is 1,048,576 UTF-16 code units.'),
      type('Encoding', 'UTF8 ASCII Unicode BigEndianUnicode Latin1 GetBytes GetByteCount GetString GetChars GetCharCount',
        'Unicode and BigEndianUnicode use UTF-16. ASCII and Latin1 replace unsupported characters with a question mark.'),
    ],
  },
  {
    name:'System.Text.Json',
    description:'Read and write JSON text for scalar values, arrays and script classes.',
    types:[
      type('JsonSerializer', 'Serialize SerializeToUtf8Bytes Deserialize',
        'Supports public properties, anonymous objects, arrays, nested lists, sets and string-key dictionaries.'),
      type('JsonSerializerOptions', 'WriteIndented PropertyNameCaseInsensitive DefaultIgnoreCondition'),
      type('JsonDocument', 'Parse RootElement Dispose', 'Keep the document alive while using its elements.'),
      type('JsonElement', 'ValueKind GetRawText ToString GetString GetBoolean GetArrayLength EnumerateArray EnumerateObject GetProperty TryGetProperty GetInt32 GetInt64 GetUInt64 GetDouble GetDecimal GetSingle TryGetInt32 TryGetInt64 TryGetUInt64 TryGetDouble TryGetDecimal TryGetSingle'),
      type('JsonProperty', 'Name Value'),
      type('JsonValueKind', 'Undefined Object Array String Number True False Null'),
      type('JsonException', 'Name Message', 'Catch this exception for malformed JSON or incompatible data.'),
    ],
  },
  {
    name:'System.Text.Json.Serialization',
    description:'Serialization settings and attributes supported by System.Text.Json.',
    types:[
      type('JsonIgnoreCondition', 'Never Always WhenWritingDefault WhenWritingNull',
        'DefaultIgnoreCondition supports omitting null or default values.'),
      type('JsonPropertyNameAttribute', '', 'A literal name on a public property changes its JSON key.'),
      type('JsonConstructorAttribute', '', 'Marks the constructor to use during deserialization.'),
    ],
  },
  {
    name:'System.Globalization',
    description:'Look up month and weekday names in the host or invariant culture.',
    types:[
      type('CultureInfo', 'InvariantCulture CurrentCulture Name DisplayName DateTimeFormat', 'DisplayName is available on InvariantCulture.'),
      type('DateTimeFormatInfo', 'GetDayName GetMonthName'),
      type('DateTimeStyles', 'None RoundtripKind'),
    ],
  },
  {
    name:'System.Text.RegularExpressions',
    description:'Match and replace text with bounded regular expressions. Patterns are limited to 1,024 characters.',
    types:[
      type('Regex', 'IsMatch Match Replace',
        'Static and instance methods support groups, alternatives, character classes and repetition. Backreferences and lookarounds are unavailable.'),
      type('RegexOptions', 'None IgnoreCase Compiled', 'Compiled is accepted as a compatibility flag.'),
      type('RegexMatchTimeoutException', 'Name Message', 'Raised when a match exceeds the supplied TimeSpan.'),
      type('Match', 'Success Value Index Length Groups'),
      type('Group', 'Success Value Index Length'),
      type('GroupCollection', 'Count', 'Use a numeric index to select a group.'),
    ],
  },
  {
    name:'System.Threading',
    description:'Use cancellation tokens and event signals on the interpreter thread. Native threads and blocking waits are unavailable.',
    types:[
      type('CancellationToken', 'None CanBeCanceled IsCancellationRequested ThrowIfCancellationRequested'),
      type('CancellationTokenSource', 'Token IsCancellationRequested Cancel CancelAfter Dispose',
        'CancelAfter schedules cancellation on the host timer queue.'),
      type('AutoResetEvent', 'Set Reset WaitOne Dispose',
        'WaitOne consumes a pending signal. Use WaitOne(0) to poll without blocking.'),
      type('Interlocked', 'Increment', 'Accepts a writable integer reference.'),
      type('Thread', 'Sleep', 'Requires an explicit synchronous sleep callback, for example to advance a virtual clock.'),
    ],
  },
  {
    name:'System.Threading.Tasks',
    description:'Cooperative asynchronous work uses promises and host timers on the current thread.',
    types:[
      type('Task', taskMembers + ' Yield Delay Run WhenAll Status',
        'Run and Delay accept cancellation tokens. Await a pending task before reading Result. Disposal cancels outstanding delays.'),
      type('TaskStatus', 'Created WaitingForActivation WaitingToRun Running WaitingForChildrenToComplete RanToCompletion Canceled Faulted'),
      type('ValueTask', taskMembers, 'Uses the same promise representation as Task.'),
    ],
  },
  {
    name:'System.Xml.Linq',
    description:'Parse XML text, edit existing attributes or build a new document in memory.',
    types:[
      type('XDocument', 'Parse Root Declaration Add Descendants Elements Element ToString',
        'Parsed documents expose Root, Descendants and ToString. Constructed documents also support Declaration, Add, Elements and Element. File access and DTDs are unavailable.'),
      type('XDeclaration', 'Version Encoding Standalone'),
      type('XElement', 'Name Attribute Elements Element Descendants Add ToString',
        'Use Add and ToString on constructed elements. Parsed elements support navigation and attribute edits.'),
      type('XName', 'LocalName NamespaceName Namespace ToString', 'Parsed names resolve namespace prefixes in their XML scope.'),
      type('XNamespace', 'Get None Xml Xmlns'),
      type('XAttribute', 'Name Value SetValue ToString', 'Use SetValue to change an existing attribute. Constructed attributes also support ToString.'),
    ],
  },
  {
    name:'System.Diagnostics',
    description:'Measure elapsed time and write diagnostic messages. Process controls are unavailable.',
    types:[
      type('Stopwatch', 'StartNew Start Stop Restart Reset IsRunning Elapsed ElapsedMilliseconds',
        'Elapsed returns a TimeSpan measured with a monotonic clock.'),
      type('Debug', 'WriteLine', 'Messages go to the configured output callback or console.debug.'),
    ],
  },
  {
    name:'System.Drawing',
    description:'Read the names and packed values of two predefined colors.',
    types:[
      type('Color', 'Black Yellow Name ToArgb', 'ToArgb returns a signed 32-bit integer.'),
    ],
  },
  {
    name:'System.ComponentModel',
    description:'Create property change arguments and report invalid enumeration arguments.',
    types:[
      type('PropertyChangedEventArgs', 'PropertyName'),
      type('InvalidEnumArgumentException', 'Name Message InnerException ParamName ToString'),
    ],
  },
  {
    name:'System.Reflection',
    builtin:true,
    description:'Inspect metadata from script declarations. Assembly loading and host member discovery are unavailable.',
    types:[
      type('BindingFlags', 'Default IgnoreCase DeclaredOnly Instance Static Public NonPublic FlattenHierarchy'),
      type('FieldInfo', 'Name DeclaringType FieldType IsStatic IsPublic IsInitOnly GetValue', 'Obtained from GetField or GetFields on a script type.'),
      type('PropertyInfo', 'Name DeclaringType PropertyType IsStatic IsPublic CanRead CanWrite GetValue', 'Obtained from GetProperty or GetProperties on a script type.'),
      type('MethodBase', 'GetCurrentMethod Name', 'GetCurrentMethod returns a descriptor with the active method name.'),
      type('Assembly', 'GetAssembly GetExecutingAssembly Location GetName', 'In-memory metadata only. Location is empty.'),
      type('AssemblyName', 'Name Version', 'Script versions come from literal AssemblyVersion attributes.'),
    ],
  },
  {
    name:'System.Timers',
    description:'Schedule recurring or one-shot callbacks. Each script can run up to 16 timers.',
    types:[
      type('Timer', 'Interval AutoReset Enabled Elapsed Start Stop Dispose',
        'The next interval starts when the handlers finish. Handler errors stop the timer and go to the host onError callback.'),
      type('ElapsedEventHandler', '', 'Connect a callback with the sender and event arguments to Elapsed.'),
      type('ElapsedEventArgs', 'SignalTime'),
    ],
  },
  unavailable('System.IO', 'Files and paths are outside the built-in runtime.',
    'Scripts cannot open local files or resolve host paths through this namespace.',
    ['File','Directory','Path','FileInfo','DirectoryInfo','DriveInfo','FileStream','MemoryStream','StreamReader','StreamWriter','BinaryReader']),
  {
    name:'System.Net',
    description:'Parse, compare and map IPv4 and IPv6 addresses in memory. DNS and network access are unavailable.',
    types:[
      type('IPAddress', 'Any None Loopback Broadcast IPv6Any IPv6None IPv6Loopback Parse TryParse IsLoopback Equals GetAddressBytes MapToIPv4 MapToIPv6 Address AddressFamily ScopeId IsIPv4MappedToIPv6 IsIPv6LinkLocal IsIPv6SiteLocal IsIPv6Multicast IsIPv6Teredo IsIPv6UniqueLocal ToString',
        'Use numeric scope IDs for IPv6. Interface names require an operating system lookup.'),
    ],
  },
  {
    name:'System.Net.Sockets',
    description:'Identify address families. Opening sockets, TCP connections and network streams is unavailable.',
    types:[type('AddressFamily','Unknown Unspecified InterNetwork InterNetworkV6')],
  },
  {
    name:'System.Runtime.InteropServices',
    description:'Calculate sequential layout sizes and read virtual platform values supplied by the host.',
    types:[
      type('Marshal','SizeOf','Supports fixed-width primitives and sequential structs with literal Pack and Size. No native memory access.'),
      type('LayoutKind','Sequential Explicit Auto','Only sequential layouts support size calculations.'),
      type('RuntimeInformation','IsOSPlatform OSDescription OSArchitecture ProcessArchitecture FrameworkDescription RuntimeIdentifier',
        'Supply environment options when creating the interpreter. Missing platform details raise an error.'),
      type('OSPlatform','Create Linux Windows OSX FreeBSD Equals ToString'),
      type('Architecture','X86 X64 Arm Arm64 Wasm S390x LoongArch64 Armv6 Ppc64le RiscV64 ToString'),
    ],
  },
];
