import { ipAddress } from './ip-address.js';
import { networkDiagnostics } from './network-diagnostics.js';
import { Thrown } from '../runtime/errors.js';

const OperationalStatus = Object.freeze({
  Up: 1, Down: 2, Testing: 3, Unknown: 4, Dormant: 5, NotPresent: 6, LowerLayerDown: 7
});
const NetworkInterfaceType = Object.freeze({
  Unknown: 1, Ethernet: 6, Ppp: 23, Loopback: 24, Wireless80211: 71,
  FastEthernetT: 62, FastEthernetFx: 69, GigabitEthernet: 117, Tunnel: 131
});

export function networkInformation(runtime) {
  const { networkInterfaces, tag, tick } = runtime;
  const addresses = ipAddress({ tag });
  const { IPAddress } = addresses.globals;
  const diagnostics = networkDiagnostics(runtime,addresses);
  const physical = new WeakMap();
  function typed(value, type) {
    tag(value, type, 'System.Net.NetworkInformation.' + type);
    return Object.freeze(value);
  }
  function address(hex) {
    const value = typed({
      ToString: () => hex,
      Equals: other => physical.get(other) === hex,
      GetAddressBytes() {
        const bytes = [];
        for (let i = 0; i < hex.length; i += 2) {
          tick();
          bytes.push(parseInt(hex.slice(i, i + 2), 16));
        }
        Object.defineProperty(bytes, Symbol.for('csharp.arrayType'), {value: 'byte[]'});
        return bytes;
      }
    }, 'PhysicalAddress');
    physical.set(value, hex);
    return value;
  }

  const None = address('');
  const adapters = networkInterfaces?.map(item => {
    const mac = item.physicalAddress ? address(item.physicalAddress) : None;
    const entries = item.addresses.map(text =>
      typed({Address: IPAddress.Parse(text)}, 'UnicastIPAddressInformation'));
    Object.defineProperty(entries, 'Count', {value: entries.length});
    const properties = typed({
      UnicastAddresses: typed(entries, 'UnicastIPAddressInformationCollection')
    }, 'IPInterfaceProperties');
    return typed({
      Id: item.id, Name: item.name, Description: item.description,
      NetworkInterfaceType: item.networkInterfaceType,
      OperationalStatus: item.operationalStatus, Speed: item.speed,
      GetIPProperties: () => properties,
      GetPhysicalAddress: () => mac
    }, 'NetworkInterface');
  });

  function configured() {
    if (!adapters) throw new Thrown({
      Name: 'PlatformNotSupportedException',
      Message: 'NetworkInterface requires the networkInterfaces option.'
    });
    return adapters;
  }
  const NetworkInterface = Object.freeze({
    GetAllNetworkInterfaces() {
      const result = configured().map(item => { tick(); return item; });
      Object.defineProperty(result, Symbol.for('csharp.arrayType'), {value: 'NetworkInterface[]'});
      return result;
    },
    GetIsNetworkAvailable() {
      return configured().some(item => {
        tick();
        return item.OperationalStatus === OperationalStatus.Up &&
          item.NetworkInterfaceType !== NetworkInterfaceType.Loopback &&
          item.NetworkInterfaceType !== NetworkInterfaceType.Tunnel;
      });
    }
  });
  return {...diagnostics,globals: {
    ...diagnostics.globals,
    NetworkInterface, NetworkInterfaceType, OperationalStatus, PhysicalAddress: Object.freeze({None})
  }};
}
