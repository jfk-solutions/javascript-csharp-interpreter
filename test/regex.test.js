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
