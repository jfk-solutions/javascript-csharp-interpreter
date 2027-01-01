import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/parser.js';
import { loadNamespaces } from '../src/clr/index.js';
import { CSharpInterpreter } from '../src/index.js';

test('SHA-2 and X509 select independent modules, including qualified static access',async()=>{
  async function selected(text) { return (await loadNamespaces(parse(text))).map(([name])=>name); }
  assert.deepEqual(await selected('class A { string Name => "SHA256"; }'),[]);
  assert.deepEqual(await selected('using System.Security.Cryptography.X509Certificates; class A {}'),
    ['System.Security.Cryptography.X509Certificates']);
  const source='class A { int Bits() => System.Security.Cryptography.SHA256.HashSizeInBits; }';
  assert.deepEqual(await selected(source),['System.Security.Cryptography']);
  const app = await new CSharpInterpreter().createAsync(source);
  try { assert.equal(app.invoke('Bits'),256); }
  finally { app.dispose(); }
});

test('SslProtocols flags load by using or qualified name without a transport',async()=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System.Security.Authentication;
    class Settings {
      public int Flags() => (int)(SslProtocols.Tls12 | SslProtocols.Tls13);
    }`, 'Settings');
  try { assert.equal(app.invoke('Flags'),15360); }
  finally { app.dispose(); }
  const qualified = await new CSharpInterpreter().createAsync(
    'class C { public int Read() => (int)System.Security.Authentication.SslProtocols.Tls12; }','C');
  try { assert.equal(qualified.invoke('Read'),3072); }
  finally { qualified.dispose(); }
});

test('script namespaces augment core and optional CLR namespaces', async () => {
  const app = await new CSharpInterpreter().createAsync(`
    namespace System.Net.Tools { class Label { public static string Text => "a#"; } }
    class App {
      string Run() => System.Uri.EscapeDataString(System.Net.Tools.Label.Text)
        + System.Net.IPAddress.Loopback.ToString();
    }`, 'App');
  assert.equal(app.invoke('Run'), 'a%23127.0.0.1');
});

test('loader selects only the closest namespace, skips literals, comments and inactive code', async ()=>{
  const unit=parse(`
    using System.Text.Json;
    // System.Collections.Generic.List
    #if NEVER
    using System.Linq;
    #endif
    class Test {
      string Description => "System.Threading.Tasks.Task";
      object F() => System . Xml . Linq . XDocument.Parse("<x/>");
    }`);
  assert.deepEqual((await loadNamespaces(unit)).map(([key])=>key),['System.Text.Json','System.Xml.Linq']);
});

test('qualified names load the same namespace for verbatim and Unicode-escaped components', async () => {
  for (const path of ['@System.Text', 'System.@Text', 'global::@System.@Text', '\\u0053ystem.T\\u0065xt', 'System.Te\u200dxt']) {
    const source = 'class C { string M() => new ' + path + '.StringBuilder("ok").ToString(); }';
    const unit = parse(source);
    assert.deepEqual([...unit.qualified], ['System.Text.StringBuilder'], path);
    assert.deepEqual((await loadNamespaces(unit)).map(([key]) => key), ['System.Text'], path);
    const app = await new CSharpInterpreter().createAsync(source, 'C');
    try { assert.equal(app.invoke('M'), 'ok', path); }
    finally { app.dispose(); }
  }
});

test('file-based C# ignores SDK directives and does not resolve packages', ()=>{
  const script=new CSharpInterpreter().create(`#!/usr/bin/env dotnet
#:sdk Microsoft.NET.Sdk
#:package Example@1.2.3
return 42;`);
  assert.equal(script.invoke('Main'),42);
});
