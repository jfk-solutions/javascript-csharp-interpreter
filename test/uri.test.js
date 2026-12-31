import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

function script() {
  return new CSharpInterpreter().create(`
    using System;
    class Test {
      string Endpoint(string input) {
        if (!Uri.IsWellFormedUriString(input, UriKind.Absolute) ||
            !Uri.TryCreate(input, UriKind.Absolute, out Uri value)) return null;
        if (value.UserInfo.Length != 0 || value.Host.Length == 0) return null;
        var host = value.HostNameType == UriHostNameType.IPv6 ? value.Host.Trim('[',']') : value.Host;
        return value.Scheme + "|" + host + "|" + (value.IsDefaultPort ? "default" : value.Port.ToString());
      }
      bool Cleared(string text) {
        Uri result = new Uri("https://example.invalid/");
        return !Uri.TryCreate(text,UriKind.Absolute,out result) && result == null;
      }
      string Address(string text) => new Uri(text).AbsoluteUri;
      string Path(string text) => new Uri(text).AbsolutePath;
      string Escape(string text) => System.Uri.EscapeDataString(text);
      bool IsIPv4(string text) => new Uri(text).HostNameType == UriHostNameType.IPv4;
      string Relative(string text) {
        if (!Uri.TryCreate(text, UriKind.Relative, out var u)) return null;
        return u.IsAbsoluteUri ? "absolute" : u.OriginalString;
      }
      string Strict(string text) {
        try { return new Uri(text).Host; }
        catch (UriFormatException) { return "invalid"; }
      }
    }`);
}

test('URI parsing handles custom scheme authorities, IPv6 and default ports in memory',()=>{
  const instance = script();
  assert.equal(instance.invoke('Endpoint','OPC.TCP://DEVICE.invalid:4840/path'),'opc.tcp|device.invalid|4840');
  assert.equal(instance.invoke('Endpoint','opc.tcp://[2001:db8::1]:4840'),'opc.tcp|2001:db8::1|4840');
  assert.equal(instance.invoke('Endpoint','https://example.invalid:443'),'https|example.invalid|default');
  assert.equal(instance.invoke('Endpoint','opc.tcp://example.invalid'),'opc.tcp|example.invalid|default');
  assert.equal(instance.invoke('Endpoint','opc.tcp://user:secret@example.invalid'),null);
  assert.equal(instance.invoke('IsIPv4','opc.tcp://192.0.2.1:8888'),true);
  assert.equal(instance.invoke('IsIPv4','opc.tcp://example.invalid'),false);
});

test('absolute paths exclude query strings and preserve escaped delimiters',()=>{
  const instance = script();
  assert.equal(instance.invoke('Address','https://EXAMPLE.invalid:443'),'https://example.invalid/');
  assert.equal(instance.invoke('Path','opc.tcp://example.invalid/a/../b%2Fc?q=1#h'),'/b%2Fc');
  assert.equal(instance.invoke('Path','https://example.invalid/hello world'),'/hello%20world');
  assert.equal(instance.invoke('Endpoint','https://example.invalid/hello world'),null);
  assert.equal(instance.invoke('Escape',"a ü/?!'()*~"),'a%20%C3%BC%2F%3F%21%27%28%29%2A~');
  assert.equal(instance.invoke('Relative','items/id?detail=1'),'items/id?detail=1');
  assert.equal(instance.invoke('Relative','https://example.invalid'),null);
});

test('failed TryCreate clears output and an invalid constructor throws a script exception',()=>{
  const instance = script();
  for (const text of [null,'','relative','http:/invalid','opc.tcp://bad host','opc.tcp://example.invalid:65536','https://[::1']) {
    assert.equal(instance.invoke('Cleared',text),true);
    assert.equal(instance.invoke('Endpoint',text),null);
  }
  assert.equal(instance.invoke('Strict','relative'),'invalid');
});

test('URI aliases, constructors and TryCreate results retain their runtime type',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using U = System.Uri;
    class Test {
      string Host(Uri value) => value.Host;
      string Run(string text) {
        if (!U.TryCreate(text, System.UriKind.Absolute, out var u)) return null;
        if (!(u is System.Uri) || !(new Uri(text) is System.Uri)) return null;
        return Host(u) + System.Uri.EscapeDataString(u.AbsolutePath);
      }
    }`);
  assert.equal(instance.invoke('Run','https://unit.invalid/a'),'unit.invalid%2Fa');
  assert.equal(instance.invoke('Run','relative'),null);
});
