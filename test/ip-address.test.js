import assert from 'node:assert/strict';
import test from 'node:test';
import { CSharpInterpreter } from '../src/index.js';

test('IP address and endpoint formatting follows the current value without coercing host objects', async t=>{
  let touched = false;
  const fake = {
    get ToString() { touched = true; return ()=>'host'; },
    toString() { touched = true; return 'host'; },
    [Symbol.toPrimitive]() { touched = true; return 'host'; }
  };
  const app = await new CSharpInterpreter({globals:{fake}}).createAsync(`
    using System.Net;
    class AddressFormatting {
      string Report(string input) {
        var address = IPAddress.Parse(input);
        var endpoint = new IPEndPoint(address, 80);
        var first = "IP: " + address + " / " + endpoint;
        endpoint.Port = 443;
        return first + $" -> {address} / {endpoint}";
      }
      string FakeConcat() => "IP: " + fake;
      string FakeInterpolation() => $"{fake}";
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Report','192.0.2.1'),
    'IP: 192.0.2.1 / 192.0.2.1:80 -> 192.0.2.1 / 192.0.2.1:443');
  assert.equal(app.invoke('Report','fe80:0:0:0:0:0:0:a%2'),
    'IP: fe80::a%2 / [fe80::a%2]:80 -> fe80::a%2 / [fe80::a%2]:443');
  assert.throws(()=>app.invoke('FakeConcat'),/Expected a scalar value/);
  assert.throws(()=>app.invoke('FakeInterpolation'),/Expected a scalar value/);
  assert.equal(touched,false);
});

test('endpoint and frame values keep transport disabled and enforce buffer limits', async () => {
  let touched = false;
  const fake = {toString(){ touched = true; return '127.0.0.1'; }};
  const app = await new CSharpInterpreter({globals:{fake}}).createAsync(`
    using System;
    using System.Threading;
    using System.Threading.Tasks;
    using System.Net;
    using System.Net.WebSockets;
    class Protocol {
      object Endpoint() => new IPEndPoint(fake, 80);
      bool Resolve() => IPEndPoint.TryParse("localhost:80", out var ep);
      async Task Client() {
        using var socket = new ClientWebSocket();
        await socket.ConnectAsync(new Uri("wss://example.invalid/"), CancellationToken.None);
      }
      int Buffer(int n) => WebSocket.CreateServerBuffer(n).Count;
    }`, 'Protocol');
  try {
    assert.throws(()=>app.invoke('Endpoint'), /Expected an IP address/);
    assert.equal(touched,false);
    assert.equal(app.invoke('Resolve'),false);
    await assert.rejects(app.invoke('Client'), /WebSocket provider/);
    assert.throws(()=>app.invoke('Buffer',100001), /array limit/);
    assert.throws(()=>app.invoke('Buffer',0), /Invalid size/);
    assert.equal(app.invoke('Buffer',16),16);
  } finally { app.dispose(); }
});

const script = await new CSharpInterpreter().createAsync(`
  using System;
  using System.Net;
  using System.Net.Sockets;
  class AddressValues {
    string Normalize(string input) {
      if (!IPAddress.TryParse(input, out var address)) return address == null ? "invalid" : "bad out";
      return address.ToString();
    }
    bool IsV4(string input) => IPAddress.Parse(input).AddressFamily == AddressFamily.InterNetwork;
    bool IsV6(string input) => IPAddress.Parse(input).AddressFamily == AddressFamily.InterNetworkV6;
    bool Local(string input) => IPAddress.IsLoopback(IPAddress.Parse(input));
    bool Equal(string a, string b) => IPAddress.Parse(a).Equals(IPAddress.Parse(b));
    bool Constants() => IPAddress.Parse("0.0.0.0").Equals(IPAddress.Any)
      && IPAddress.Parse("255.255.255.255").Equals(IPAddress.None)
      && IPAddress.Broadcast.Equals(IPAddress.None)
      && IPAddress.Parse("::").Equals(IPAddress.IPv6None)
      && IPAddress.IPv6Any.Equals(IPAddress.IPv6None)
      && IPAddress.IsLoopback(IPAddress.IPv6Loopback)
      && IPAddress.IsLoopback(IPAddress.Loopback);
    string Scoped() {
      var source = IPAddress.Parse("[fe80::a%12]");
      var bytes = source.GetAddressBytes();
      var copy = new IPAddress(bytes, source.ScopeId);
      bytes[0] = 0;
      return copy.IsIPv6LinkLocal && source.Equals(copy) ? copy.ToString() : "error";
    }
    bool Bytes() {
      var address = new IPAddress(new byte[] { 192, 0, 2, 1 });
      var mapped = address.MapToIPv6();
      return mapped.IsIPv4MappedToIPv6 && mapped.MapToIPv4().Equals(address)
        && new IPAddress(address.Address).Equals(address)
        && mapped.GetAddressBytes().Length == 16;
    }
    string Error(string value) {
      try { IPAddress.Parse(value); return "ok"; }
      catch (FormatException) { return "format"; }
      catch (ArgumentNullException) { return "null"; }
    }
  }`);

test('literal IPv4 parsing supports legacy components and network byte order', () => {
  for (const text of ['127.1', '0177.0.0.1', '0x7f000001', '127.0.1', '2130706433'])
    assert.equal(script.invoke('Normalize', text), '127.0.0.1');
  assert.ok(script.invoke('IsV4', '192.0.2.1'));
  assert.ok(script.invoke('Local', '127.200.1.1'));
  assert.equal(script.invoke('Local', '192.0.2.1'), false);
  assert.ok(script.invoke('Bytes'));
  assert.ok(script.invoke('Constants'));
});

test('IPv6 formatting compresses the first longest run and keeps numeric scope IDs', () => {
  assert.equal(script.invoke('Normalize', '2001:0DB8:0:0:1:0:0:2'), '2001:db8::1:0:0:2');
  assert.equal(script.invoke('Normalize', '::FFFF:c000:201'), '::ffff:192.0.2.1');
  assert.equal(script.invoke('Normalize', '[::1]:8080'), '::1');
  assert.ok(script.invoke('IsV6', '::ffff:192.0.2.1'));
  assert.ok(script.invoke('Equal', '::ffff:c000:201', '::ffff:192.0.2.1'));
  assert.equal(script.invoke('Equal', 'fe80::a%1', 'fe80::a%2'), false);
  assert.equal(script.invoke('Scoped'), 'fe80::a%12');
});

test('invalid literals fail without resolving hostnames or interface names', () => {
  for (const text of [null, '', ' 127.0.0.1', '1.2.3.4.5', '256.0.1.2', '1.2.99999', '1.2.3.08',
    '1.2.3.4:80', 'localhost', '1:2:3', ':::1', '1::2::3', '::ffff:127.1', '1:2:3:4:5:6:7:8::',
    'fe80::1%loopback', '::%4294967296', '[::1', '0'.repeat(1024)])
    assert.equal(script.invoke('Normalize', text), 'invalid', text);
  assert.equal(script.invoke('Error', null), 'null');
  assert.equal(script.invoke('Error', 'example.invalid'), 'format');
});

test('fully qualified address families load without exposing networking services', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    class Literals {
      bool Family() => System.Net.IPAddress.Loopback.AddressFamily ==
        System.Net.Sockets.AddressFamily.InterNetwork;
      object Missing() => System.Net.Dns;
      object Unavailable() => System.Net.Sockets.Socket;
    }`);
  assert.ok(instance.invoke('Family'));
  assert.throws(() => instance.invoke('Missing'), /Unavailable/);
  assert.throws(() => instance.invoke('Unavailable'), /Unavailable/);
});

const diagnostics = `
  using System;
  using System.Net;
  using System.Net.NetworkInformation;
  class Diagnostics {
    string Echo() {
      using var ping = new Ping();
      byte[] bytes = [1,2,255];
      PingReply reply = ping.Send("STATION.TEST", 12, bytes);
      bytes[0] = 0;
      if (reply.Status != IPStatus.Success || !(reply is PingReply)) return "error";
      return reply.Address.ToString()+":"+reply.RoundtripTime+":"+Convert.ToHexString(reply.Buffer);
    }
    string Status(string host, int timeout) {
      using var ping = new Ping();
      var r = ping.Send(host,timeout,new byte[]{1,2});
      return r.Status.ToString()+":"+r.RoundtripTime+":"+r.Buffer.Length;
    }
    bool Disposed() {
      var ping = new Ping();
      ping.Dispose();
      try { ping.Send("station.test"); return false; }
      catch (ObjectDisposedException) { return true; }
    }
    string Listeners() {
      var global = IPGlobalProperties.GetIPGlobalProperties();
      var listeners = global.GetActiveTcpListeners();
      if (listeners.Length == 0) return "empty";
      listeners[0].Port = 1234;
      var fresh = global.GetActiveTcpListeners();
      return fresh[0].ToString()+","+fresh[1].ToString();
    }
  }`;

test('virtual ping echoes copied bytes and honors explicit statuses and simulated delays', async () => {
  const virtualPing = [{host:'station.test',address:'192.0.2.8',roundtripTime:12},
                       {host:'bad.test',status:11003}];
  const virtualTcpListeners = [{address:'192.0.2.9',port:80},{address:'2001:db8::1',port:443}];
  const runtime = new CSharpInterpreter({virtualPing,virtualTcpListeners});
  virtualPing[0].roundtripTime = 5000;
  virtualTcpListeners[0].port = 0;
  const app = await runtime.createAsync(diagnostics);
  try {
    assert.equal(app.invoke('Echo'),'192.0.2.8:12:0102FF');
    assert.equal(app.invoke('Status','bad.test',100),'DestinationHostUnreachable:0:0');
    assert.equal(app.invoke('Status','station.test',11),'TimedOut:0:0');
    assert.equal(app.invoke('Status','absent.test',100),'TimedOut:0:0');
    assert.equal(app.invoke('Listeners'),'192.0.2.9:80,[2001:db8::1]:443');
    assert.equal(app.invoke('Disposed'),true);
    assert.throws(()=>app.invoke('Status','station.test',-1),/Invalid ping timeout/);
  } finally { app.dispose(); }
});

test('virtual SendPingAsync completes immediately with independent option and byte snapshots', async () => {
  const app = await new CSharpInterpreter({virtualPing:[{host:'192.0.2.1',roundtripTime:60000}]})
    .createAsync(`using System;
      using System.Net;
      using System.Net.NetworkInformation;
      using System.Threading.Tasks;
      class Probe {
        async Task<bool> Echo() {
          using var ping = new Ping();
          var data = new byte[] { 4,5 };
          var options = new PingOptions(32,true);
          Task<PingReply> task = ping.SendPingAsync(IPAddress.Parse("192.0.2.1"),60000,data,options);
          if (!task.IsCompletedSuccessfully) return false;
          data[0] = 9;
          options.Ttl = 64;
          options.DontFragment = false;
          var reply = await task;
          return reply.Status == IPStatus.Success && reply.Buffer[0] == 4 &&
            reply.Options.Ttl == 32 && reply.Options.DontFragment && reply.RoundtripTime == 60000;
        }
        async Task<bool> Expired() {
          using var ping = new Ping();
          var reply = await ping.SendPingAsync("192.0.2.1",1);
          return reply.Status == IPStatus.TimedOut && reply.Buffer.Length == 0 && reply.Options == null;
        }
        bool Defaults() {
          using var ping = new Ping();
          var o = new PingOptions();
          var reply = ping.Send("192.0.2.1",60000,new byte[0],o);
          if (reply.Options.Ttl != 128 || reply.Options.DontFragment) return false;
          try { o.Ttl = 0; return false; }
          catch (ArgumentOutOfRangeException) { return o.Ttl == 128; }
        }
      }`);
  try {
    assert.equal(await app.invoke('Echo'),true);
    assert.equal(await app.invoke('Expired'),true);
    assert.equal(app.invoke('Defaults'),true);
  } finally { app.dispose(); }
});

test('async ping requires explicit fixtures and rejects forged option objects without reading them', async () => {
  let touched = false;
  const fake = {get Ttl() { touched = true; }};
  const source = `using System.Net.NetworkInformation;
    class Probe {
      object Run() => new Ping().SendPingAsync("station.test",1,new byte[1],fake);
    }`;
  for (const [virtualPing,error] of [[undefined,/virtualPing/],[[],/Expected local PingOptions/]]) {
    const app = await new CSharpInterpreter({globals:{fake},virtualPing}).createAsync(source);
    try { assert.throws(()=>app.invoke('Run'),error); }
    finally { app.dispose(); }
  }
  assert.equal(touched,false);
});

test('diagnostics require explicit fixtures and accept empty configurations', async () => {
  const app = await new CSharpInterpreter().createAsync(diagnostics);
  try {
    assert.throws(()=>app.invoke('Echo'),/virtualPing/);
    assert.throws(()=>app.invoke('Listeners'),/virtualTcpListeners/);
  } finally { app.dispose(); }
  const empty = await new CSharpInterpreter({virtualPing:[],virtualTcpListeners:[]}).createAsync(diagnostics);
  try {
    assert.equal(empty.invoke('Status','station.test',100),'TimedOut:0:0');
    assert.equal(empty.invoke('Listeners'),'empty');
  } finally { empty.dispose(); }
});

test('network fixtures and payloads are bounded and avoid host accessors', async () => {
  let touched = false;
  assert.throws(()=>new CSharpInterpreter({virtualPing:[{get host(){ touched=true; }}]}),TypeError);
  assert.throws(()=>new CSharpInterpreter({virtualPing:new Array(257)}),TypeError);
  assert.throws(()=>new CSharpInterpreter({virtualTcpListeners:[{address:'::',port:65536}]}),RangeError);
  const data = Object.defineProperty([],0,{get(){ touched=true; }});
  const app = await new CSharpInterpreter({virtualPing:[],globals:{data,large:new Array(65501)}})
    .createAsync(`using System.Net.NetworkInformation;
      class App {
        object Unsafe() => new Ping().Send("station.test",1,data);
        object Large() => new Ping().Send("station.test",1,large);
      }`);
  try {
    assert.throws(()=>app.invoke('Unsafe'),/Invalid ping data/);
    assert.throws(()=>app.invoke('Large'),/too large/);
    assert.equal(touched,false);
  } finally { app.dispose(); }
});
