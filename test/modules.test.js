import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/parser.js';
import { loadNamespaces } from '../src/clr/index.js';
import { CSharpInterpreter } from '../src/index.js';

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

test('file-based C# ignores SDK directives and does not resolve packages', ()=>{
  const script=new CSharpInterpreter().create(`#!/usr/bin/env dotnet
#:sdk Microsoft.NET.Sdk
#:package Example@1.2.3
return 42;`);
  assert.equal(script.invoke('Main'),42);
});
