import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = 'using System.Text.RegularExpressions; class Pattern { ' +
  'bool Matches(string input, string pattern) => Regex.IsMatch(input, pattern); }';

test('Regex.IsMatch handles anchored IPv4 validation and noncapturing groups', async () => {
  const script = await new CSharpInterpreter().createAsync(source);
  const octet = '(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)';
  const address = '^(?:' + octet + '\\.){3}' + octet + '$';
  for (const value of ['0.0.0.0', '192.168.10.1', '255.255.255.255'])
    assert.equal(script.invoke('Matches', value, address), true);
  for (const value of ['256.1.1.1', '1.2.3', '1x2x3x4', '127.0.0.1a', ' 10.1.2.3'])
    assert.equal(script.invoke('Matches', value, address), false);
});

test('Regex processes ambiguous nested repetitions without backtracking and honours limits', async () => {
  const script = await new CSharpInterpreter().createAsync(source);
  const matches = (input, pattern) => script.invoke('Matches', input, pattern);
  assert.equal(matches('code=42;', '\\d{2,4};'), true);
  assert.equal(matches('a'.repeat(1000) + '!', '^(a|aa)+$'), false);
  assert.equal(matches('aaa', '^(a*)*$'), true);
  assert.throws(() => matches('abc', '(?=a)'), /unsupported regex/);
  assert.throws(() => matches('abc', '(a)\\1'), /unsupported regex/);
  assert.throws(() => matches('abc', 'a{128}'.repeat(40)), /Regex state limit/);
  const limited = await new CSharpInterpreter({maxSteps:100}).createAsync(source);
  assert.throws(() => limited.invoke('Matches','a'.repeat(200), 'b'), /Step limit/);
});

test('Regex.Match preserves ordered alternatives, capture indices and optional groups', async () => {
  const script = await new CSharpInterpreter().createAsync(
    'using System.Text.RegularExpressions; class Test {' +
    'object Run(string input, string pattern) => Regex.Match(input, pattern);' +
    'int Count() => Regex.Match("42", "(4)(2)").Groups.Count;' +
    'string Capture() => Regex.Match("42", "(4)(2)").Groups[2].Value; }');
  const match = (input,pattern) => script.invoke('Run',input,pattern);
  const first = match('abc15-end', '(\\d+)(\\.\\d+)?');
  assert.equal(first.Success,true);
  assert.equal(first.Index,3);
  assert.equal(first.Length,2);
  assert.equal(first.Groups[0].Value,'15');
  assert.equal(first.Groups[1].Value,'15');
  assert.equal(first.Groups[2].Success,false);
  assert.equal(script.invoke('Count'),3);
  assert.equal(script.invoke('Capture'),'2');
  assert.equal(match('abcd','a|abc').Value,'a');
  assert.equal(match('abcd','abc|a').Value,'abc');
  assert.equal(match('abcd','a.+?').Value,'ab');
  assert.equal(match('abaz','(a|b)+').Groups[1].Index,2);
  assert.equal(match('miss','(x)').Success,false);
});

test('compiled patterns, inline case options, word boundaries and timeout checks', async () => {
  const script = await new CSharpInterpreter().createAsync(
    'using System; using System.Text.RegularExpressions; class Test {' +
    'Regex r = new(@"^\\w+-(\\d+)$", RegexOptions.Compiled | RegexOptions.IgnoreCase, TimeSpan.FromSeconds(1));' +
    'string Match(string text) => r.Match(text).Groups[1].Value;' +
    'bool Valid(string text) => r.IsMatch(text);' +
    'bool Case(string text) => Regex.Match(text, "hello", RegexOptions.IgnoreCase).Success;' +
    'bool Local(string input, string pattern) => Regex.IsMatch(input,pattern);' +
    'void Bad() { Regex.Match("", "x", RegexOptions.None, TimeSpan.Zero); } }');
  assert.equal(script.invoke('Match','abc-456'),'456');
  assert.equal(script.invoke('Valid','abc-456'),true);
  assert.equal(script.invoke('Case','hELLo'),true);
  assert.equal(script.invoke('Local','AAxy','(?i:aa)xy'),true);
  assert.equal(script.invoke('Local','AAXY','(?i:aa)xy'),false);
  assert.equal(script.invoke('Local','x cat.','(?i)\\bCAT\\b'),true);
  assert.equal(script.invoke('Local','scatter','(?i)\\bCAT\\b'),false);
  assert.throws(() => script.invoke('Bad'),/timeout/);
});

test('Regex.Replace expands captures in order and advances after empty matches', async () => {
  const script = await new CSharpInterpreter().createAsync(
    'using System.Text.RegularExpressions; class C {' +
    'string R(string input,string pattern,string replacement) => Regex.Replace(input,pattern,replacement); }');
  const replace = (...args) => script.invoke('R', ...args);
  assert.equal(replace('abcdefg','(.{3})','$1/'),'abc/def/g');
  assert.equal(replace('ab cd','(\\w)(\\w)','$2$1$$'),'ba$ dc$');
  assert.equal(replace('ab','','-'),'-a-b-');
  assert.throws(() => replace('x'.repeat(1100),'x','$&'.repeat(1000)),/Step limit/);
});

test('Regex.Split includes matched delimiters, honors count/startat and handles empty matches',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Text.RegularExpressions;
    class Test {
      string[] Split(string input, int count, int start) => new Regex("(:)|(,)").Split(input,count,start);
      string[] Empty() => Regex.Split("ab","");
      string[] Ignore() => Regex.Split("axBXc","x",RegexOptions.IgnoreCase);
    }`);
  assert.deepEqual(instance.invoke('Split','a:b,c:',0,0),['a',':','b',',','c',':','']);
  assert.deepEqual(instance.invoke('Split','a:b,c:',2,2),['a:b',',','c:']);
  assert.deepEqual(instance.invoke('Split','a:b,c:',1,0),['a:b,c:']);
  assert.deepEqual(instance.invoke('Empty'),['','a','b','']);
  assert.deepEqual(instance.invoke('Ignore'),['a','B','c']);
  assert.throws(()=>instance.invoke('Split','a',-1,0),/count/);
  assert.throws(()=>instance.invoke('Split','a',1,2),/position/);
});

test('Regex.Matches retains repeated captures of the winning branch only',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Text.RegularExpressions;
    class Test {
      string Run() {
        var matches = Regex.Matches("abb aab", "(a|b)+b(c)?");
        var g = matches[0].Groups[1];
        var missing = matches[0].Groups[2];
        return $"{matches.Count}:{matches[1].Index}:{g}:{g.Index}:{g.Captures.Count}:" +
          $"{g.Captures[0].Value}:{g.Captures[1].Index}:{missing.Captures.Count}:{matches[0].Captures[0]}";
      }
      int Count() => new Regex("").Matches("ab",1).Count;
      int Start() => new Regex("a").Match("aba",1).Index;
    }`);
  assert.equal(instance.invoke('Run'),'2:4:b:1:2:a:1:0:abb');
  assert.equal(instance.invoke('Count'),2);
  assert.equal(instance.invoke('Start'),2);
});

test('MatchEvaluator runs once per match, emits literal replacement text and respects count/startat',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Text.RegularExpressions;
    class Test {
      int calls;
      string Substitute(Match m) { calls++; return "$1" + m.Groups[1].Value; }
      string Run() => new Regex("(a)").Replace("abaaba",Substitute,2,1) + ":" + calls;
      string Lambda() => Regex.Replace("ab","",m => $"[{m.Index}]");
      string Template() => new Regex("a").Replace("abaaba","X",2,1);
      string Invalid() => Regex.Replace("x","x",m => 7);
      string Large(string s) => Regex.Replace("xx","x",m => s);
    }`);
  assert.equal(instance.invoke('Run'),'ab$1a$1aba:2');
  assert.equal(instance.invoke('Lambda'),'[0]a[1]b[2]');
  assert.equal(instance.invoke('Template'),'abXXba');
  assert.throws(()=>instance.invoke('Invalid'),/string/);
  assert.throws(()=>instance.invoke('Large','x'.repeat(524289)),/String limit/);
});

test('regex collection, split and evaluator operations share the interpreter step budget',async()=>{
  const instance = await new CSharpInterpreter({maxSteps:150}).createAsync(`
    using System.Text.RegularExpressions;
    class Test {
      int Many(string s) => Regex.Matches(s,"").Count;
      int Parts(string s) => Regex.Split(s,"").Length;
      string Substitute(string s) => Regex.Replace(s,".",m => m.Value);
    }`);
  for (const method of ['Many','Parts','Substitute'])
    assert.throws(()=>instance.invoke(method,'x'.repeat(1000)),/Step limit/);
});

test('named captures follow unnamed group numbers and support both .NET naming forms',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Text.RegularExpressions;
    class Test {
      Regex r = new Regex("(?<first>a)(b)(?'last'c)?");
      string Run(string input) {
        var groups = r.Match(input).Groups;
        var a = groups["first"];
        var c = groups["last"];
        return $"{a.Name}:{a.Value}:{groups[1].Value}:{groups[2].Value}:{c.Success}:{c.Value}";
      }
      string Metadata() => string.Join("/",r.GetGroupNames()) + ":" + string.Join("/",r.GetGroupNumbers())
        + ":" + r.GroupNameFromNumber(2) + ":" + r.GroupNumberFromName("last");
      string Replace(string value) => r.Replace("abc ab",value);
      string Callback() => r.Replace("abc",m => m.Groups["last"].Value + m.Groups["first"].Value);
    }`);
  assert.equal(instance.invoke('Run','abc'),'first:a:b:a:True:c');
  assert.equal(instance.invoke('Run','ab'),'first:a:b:a:False:');
  assert.equal(instance.invoke('Metadata'),'0/1/first/last:0/1/2/3:first:3');
  assert.equal(instance.invoke('Replace','${last}-$1-${first}-${2}'),'c-b-a-a -b-a-a');
  assert.equal(instance.invoke('Replace','${unknown}$$'),'${unknown}$ ${unknown}$');
  assert.equal(instance.invoke('Callback'),'ca');
});

test('duplicate names collect captures in completion order without polluting Regex.Split',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Text.RegularExpressions;
    class Test {
      string Run() {
        var g = Regex.Match("abc","(?<part>a(?<part>b)c)").Groups["part"];
        return $"{g.Value}:{g.Captures.Count}:{g.Captures[0]}:{g.Captures[1]}";
      }
      string[] Split() => Regex.Split("XabY","(?<x>a)(?<x>b)");
      string Repeated() {
        var g = Regex.Match("abc", "(?<letter>.)+").Groups["letter"];
        return $"{g.Value}:{g.Captures.Count}:{g.Captures[1].Index}";
      }
    }`);
  assert.equal(instance.invoke('Run'),'abc:2:b:abc');
  assert.deepEqual(instance.invoke('Split'),['X','b','Y']);
  assert.equal(instance.invoke('Repeated'),'c:3:1');
});

test('group names are data keys and never grant access to JavaScript properties',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Text.RegularExpressions;
    class Test {
      string Run(string input,string name) {
        var groups = Regex.Match(input,"(?<__proto__>x)(?<Count>y)(?<constructor>z)").Groups;
        var g = groups[name];
        return $"{groups.Count}:{g.Success}:{g.Value}";
      }
      bool Invalid(string pattern) => Regex.IsMatch("abc",pattern);
    }`);
  for (const [name,value] of [['__proto__','x'],['Count','y'],['constructor','z']])
    assert.equal(instance.invoke('Run','xyz',name),'4:True:'+value);
  for (const key of ['prototype','map','length','toString','missing'])
    assert.equal(instance.invoke('Run','xyz',key),'4:False:');
  assert.equal(instance.invoke('Run','abc','constructor'),'1:False:');
  for (const pattern of ['(?<>x)','(?<4word>x)','(?<x-y>x)','(?<=x)y','(?<x>a)\\k<x>'])
    assert.throws(()=>instance.invoke('Invalid',pattern),/unsupported regex/);
  assert.throws(()=>instance.invoke('Invalid','(?<a>x)'.repeat(65)),/group limit/);
});
