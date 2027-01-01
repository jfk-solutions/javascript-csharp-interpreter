import assert from 'node:assert/strict';
import test from 'node:test';
import { CSharpInterpreter } from '../src/index.js';

test('endpoint and frame values keep transport disabled and enforce buffer limits', async () => {
  let touched = false;
  const fake = {toString(){ touched = true; return '127.0.0.1'; }};
  const app = await new CSharpInterpreter({globals:{fake}}).createAsync(`
    using System.Net;
    using System.Net.WebSockets;
    class Protocol {
      object Endpoint() => new IPEndPoint(fake, 80);
      bool Resolve() => IPEndPoint.TryParse("localhost:80", out var ep);
      object Client() => new ClientWebSocket();
      int Buffer(int n) => WebSocket.CreateServerBuffer(n).Count;
    }`, 'Protocol');
  try {
    assert.throws(()=>app.invoke('Endpoint'), /Expected an IP address/);
    assert.equal(touched,false);
    assert.equal(app.invoke('Resolve'),false);
    assert.throws(()=>app.invoke('Client'), /Unavailable class: ClientWebSocket/);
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
