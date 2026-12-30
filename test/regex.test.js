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
