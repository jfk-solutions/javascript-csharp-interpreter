import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = `
  using System;
  using System.Net.NetworkInformation;
  using System.Net.Sockets;
  class Adapters {
    bool Available() => NetworkInterface.GetIsNetworkAvailable();
    int Count() => NetworkInterface.GetAllNetworkInterfaces().Length;
    string Name() {
      NetworkInterface[] adapters = NetworkInterface.GetAllNetworkInterfaces();
      var first = adapters[0];
      adapters[0] = null;
      if (first.OperationalStatus != OperationalStatus.Up ||
          first.NetworkInterfaceType != NetworkInterfaceType.Ethernet) return "inactive";
      return first.Id + ":" + first.Name + ":" + first.Description + ":" + first.Speed;
    }
    string Physical() {
      var address = NetworkInterface.GetAllNetworkInterfaces()[0].GetPhysicalAddress();
      var bytes = address.GetAddressBytes();
      bytes[0] = 0;
      return address.ToString() + ":" + address.GetAddressBytes()[0];
    }
    string IPs() {
      var entries = NetworkInterface.GetAllNetworkInterfaces()[0].GetIPProperties().UnicastAddresses;
      string result = entries.Count + ":" + entries[0].Address.ToString();
      foreach (var entry in entries) {
        if (entry.Address.AddressFamily == AddressFamily.InterNetworkV6)
          result += ":" + entry.Address.ToString();
      }
      return result;
    }
  }`;

const create = networkInterfaces => new CSharpInterpreter({ networkInterfaces }).createAsync(source);
const adapter = { id: 'nic1', name: 'LAN', networkInterfaceType: 6, operationalStatus: 1 };

test('network information is unavailable by default, distinct from an explicitly empty list', async () => {
  const offline = await create();
  for (const method of ['Count', 'Available'])
    assert.throws(() => offline.invoke(method), e => e.value?.Name === 'PlatformNotSupportedException');
  const empty = await create([]);
  assert.equal(empty.invoke('Count'), 0);
  assert.equal(empty.invoke('Available'), false);
});

test('network information snapshots virtual adapters and exposes fresh arrays and IP values', async () => {
  const data = [{ ...adapter, description: 'test', speed: 1000000000,
    physicalAddress: 'aa:01:02:ff:bb:00', addresses: ['192.0.2.1', '2001:db8::1'] }];
  const interpreter = new CSharpInterpreter({ networkInterfaces: data });
  data[0].addresses.length = 0;
  data[0].name = 'changed';
  data.length = 0;
  const script = await interpreter.createAsync(source);
  assert.equal(script.invoke('Name'), 'nic1:LAN:test:1000000000');
  assert.equal(script.invoke('Count'), 1);
  assert.equal(script.invoke('Physical'), 'AA0102FFBB00:170');
  assert.equal(script.invoke('IPs'), '2:192.0.2.1:2001:db8::1');
  assert.equal(script.invoke('Available'), true);
});

test('an active loopback or tunnel and a disconnected adapter do not count as available', async () => {
  const script = await create([
    { ...adapter, networkInterfaceType: 24 },
    { ...adapter, networkInterfaceType: 131 },
    { ...adapter, operationalStatus: 2 },
    { id: 'inactive', name: 'unknown' }
  ]);
  assert.equal(script.invoke('Available'), false);
});

test('invalid profiles reject oversized lists, malformed addresses and getters', async () => {
  for (const networkInterfaces of [Array(65).fill(adapter), [{ ...adapter, speed: -1 }],
    [{ ...adapter, physicalAddress: '12:3' }], [{ ...adapter, get name() { throw new Error('getter'); } }]])
    assert.throws(() => new CSharpInterpreter({ networkInterfaces }), /network interface/);
  await assert.rejects(create([{ ...adapter, addresses: ['not-an-ip'] }]), e => e.value?.Name === 'FormatException');
});
