import { Thrown } from '../runtime/errors.js';
import { isReference } from '../runtime/references.js';
import { isArray, itemAt } from './sequence.js';
import { HttpStatusCode, statusType } from './http-status.js';
import { registerFormatter } from './system/strings.js';

export const AddressFamily = Object.freeze({
  Unknown: -1, Unspecified: 0, InterNetwork: 2, InterNetworkV6: 23
});
const addresses = new WeakMap();
const zeros = count => Array(count).fill(0);

function fail(Name, Message) { throw new Thrown({ Name, Message }); }

// IPv4 accepts the historical one-, two- and three-part forms. The final
// component occupies all remaining octets. Embedded IPv4 uses dotted decimal.
function ipv4(text, embedded = false) {
  const parts = text.split('.');
  if (parts.length > 4 || (embedded && parts.length !== 4)) return;
  const bytes = [];
  for (const [index, part] of parts.entries()) {
    let value;
    if (/^(?:0|[1-9][0-9]*)$/.test(part)) value = Number(part);
    else if (!embedded && /^0[0-7]+$/.test(part)) value = parseInt(part, 8);
    else if (!embedded && /^0[xX][0-9a-fA-F]+$/.test(part)) value = Number(part);
    else return;
    const width = index === parts.length - 1 ? 4 - index : 1;
    if (value >= 256 ** width) return;
    for (let i = width - 1; i >= 0; i--) bytes.push((value >>> (i * 8)) & 255);
  }
  return bytes;
}

function ipv6(text) {
  if (text.startsWith('[')) {
    const match = /^\[([^\[\]]+)\](?::(?:[0-9]*|0[xX][0-9a-fA-F]+))?$/.exec(text);
    if (!match) return;
    text = match[1];
  }
  let scope = 0;
  const percent = text.indexOf('%');
  if (percent >= 0) {
    // Interface-name resolution requires host network access. Only numeric
    // scopes are accepted by this in-memory parser.
    const id = text.slice(percent + 1);
    if (!/^[0-9]+$/.test(id) || Number(id) > 0xffffffff) return;
    scope = Number(id);
    text = text.slice(0, percent);
  }
  if (text.includes('.')) {
    const start = text.lastIndexOf(':') + 1;
    const tail = ipv4(text.slice(start), true);
    if (!start || !tail) return;
    text = text.slice(0, start) + (tail[0] * 256 + tail[1]).toString(16)
      + ':' + (tail[2] * 256 + tail[3]).toString(16);
  }
  const halves = text.split('::');
  if (halves.length > 2) return;
  const fields = part => part ? part.split(':') : [];
  const left = fields(halves[0]), right = fields(halves[1]);
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return;
  if (![...left, ...right].every(word => /^[0-9a-fA-F]{1,4}$/.test(word))) return;
  const words = [...left, ...zeros(missing), ...right].map(word => parseInt(word, 16));
  return {bytes: words.flatMap(word => [word >>> 8, word & 255]), scope};
}

function parse(text) {
  if (typeof text !== 'string' || text.length > 128 || /\s/.test(text)) return;
  if (text.includes(':')) return ipv6(text);
  const bytes = ipv4(text);
  if (bytes) return {bytes, scope: 0};
}

function formatIPv6(bytes, scope) {
  const words = [];
  for (let i = 0; i < bytes.length; i += 2) words.push(bytes[i] * 256 + bytes[i + 1]);
  const mixed = words[6] !== 0 && (
    words.slice(0, 4).every(n => !n) && (
      words[4] === 0 && (words[5] === 0 || words[5] === 0xffff) ||
      words[4] === 0xffff && words[5] === 0
    ) || words[4] === 0 && words[5] === 0x5efe
  );
  const fields = words.slice(0, mixed ? 6 : 8).map(n => n.toString(16));
  // Compress only the longest run of at least two zero fields, preferring
  // the first run in case of a tie.
  let start = -1, length = 1;
  for (let i = 0; i < fields.length;) {
    if (fields[i] !== '0') { i++; continue; }
    const from = i;
    while (fields[i] === '0') i++;
    if (i - from > length) { start = from; length = i - from; }
  }
  if (mixed) fields.push(bytes.slice(12).join('.'));
  const result = start < 0 ? fields.join(':') :
    fields.slice(0, start).join(':') + '::' + fields.slice(start + length).join(':');
  return scope ? result + '%' + scope : result;
}

export function addressText(value) { return addresses.has(value) ? value.ToString() : undefined; }

function equals(left, right) {
  const a = addresses.get(left), b = addresses.get(right);
  return !!a && !!b && a.scope === b.scope && a.bytes.length === b.bytes.length
    && a.bytes.every((byte, i) => byte === b.bytes[i]);
}

function unsigned(value) {
  if (typeof value === 'bigint') value = Number(value);
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
    fail('ArgumentOutOfRangeException', 'Expected an unsigned 32-bit value');
  return value;
}

export function ipAddress({ tag, registerEnum } = {}) {
  registerEnum?.(statusType,HttpStatusCode);
  function create(bytes, scope = 0) {
    const v6 = bytes.length === 16;
    const mapped = v6 && bytes.slice(0, 10).every(n => !n) && bytes[10] === 255 && bytes[11] === 255;
    const value = Object.freeze({
      AddressFamily: v6 ? AddressFamily.InterNetworkV6 : AddressFamily.InterNetwork,
      IsIPv4MappedToIPv6: mapped,
      IsIPv6LinkLocal: v6 && bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80,
      IsIPv6SiteLocal: v6 && bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0xc0,
      IsIPv6Multicast: v6 && bytes[0] === 0xff,
      IsIPv6Teredo: v6 && bytes[0] === 0x20 && bytes[1] === 1 && !bytes[2] && !bytes[3],
      IsIPv6UniqueLocal: v6 && (bytes[0] & 0xfe) === 0xfc,
      get ScopeId() {
        if (!v6) fail('InvalidOperationException', 'ScopeId requires an IPv6 address');
        return scope;
      },
      get Address() {
        if (v6) fail('InvalidOperationException', 'Address requires an IPv4 address');
        return bytes.reduceRight((n, byte) => n * 256 + byte, 0);
      },
      Equals: other => equals(value, other),
      GetAddressBytes() {
        const copy = bytes.slice();
        Object.defineProperty(copy, Symbol.for('csharp.arrayType'), {value: 'byte[]'});
        return copy;
      },
      MapToIPv4: () => v6 ? create(bytes.slice(12)) : value,
      MapToIPv6: () => v6 ? value : create([...zeros(10), 255, 255, ...bytes]),
      ToString: () => v6 ? formatIPv6(bytes, scope) : bytes.join('.')
    });
    addresses.set(value, { bytes, scope });
    registerFormatter(value, value.ToString);
    tag?.(value, 'IPAddress', 'System.Net.IPAddress');
    return value;
  }

  function construct(input, scope) {
    if (input == null) fail('ArgumentNullException', 'Expected an address');
    if (typeof input === 'number' || typeof input === 'bigint') {
      if (scope !== undefined) fail('ArgumentException', 'Expected IPv6 bytes for a scoped address');
      const n = unsigned(input);
      return create([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24]);
    }
    const length = isArray(input) ? input.length : 0;
    if (length !== 16 && (length !== 4 || scope !== undefined))
      fail('ArgumentException', 'Expected 4 IPv4 or 16 IPv6 bytes');
    const bytes = [];
    for (let i = 0; i < length; i++) {
      const byte = itemAt(input, i);
      if (!Number.isInteger(byte) || byte < 0 || byte > 255)
        fail('ArgumentException', 'Invalid byte');
      bytes.push(byte);
    }
    return create(bytes, scope === undefined ? 0 : unsigned(scope));
  }

  const Loopback = create([127, 0, 0, 1]);
  const Broadcast = create([255, 255, 255, 255]);
  const IPv6Loopback = create([...zeros(15), 1]);
  const IPv6Any = create(zeros(16));
  const IPAddress = Object.freeze({
    Any: create(zeros(4)), Loopback, None: Broadcast, Broadcast,
    IPv6Any, IPv6Loopback, IPv6None: IPv6Any,
    Parse(text) {
      if (text == null) fail('ArgumentNullException', 'Address is null');
      const result = parse(text);
      if (!result) fail('FormatException', 'Invalid IP address');
      return create(result.bytes, result.scope);
    },
    TryParse(text, output) {
      if (!isReference(output) || output.modifier !== 'out') throw new TypeError('Expected an out argument');
      const result = parse(text);
      output.set(result ? create(result.bytes, result.scope) : null);
      return !!result;
    },
    IsLoopback(value) {
      if (value == null) fail('ArgumentNullException', 'Address is null');
      const data = addresses.get(value);
      if (!data) fail('ArgumentException', 'Expected an IP address');
      return data.bytes.length === 4 ? data.bytes[0] === 127 : equals(value, IPv6Loopback);
    },
    Equals: (a, b) => a === b || equals(a, b)
  });
  const endpoints = new WeakSet();
  function endpoint(address,port) {
    function setAddress(value) {
      if (value==null) fail('ArgumentNullException','Missing IP address');
      if (!addresses.has(value)) fail('ArgumentException','Expected an IP address');
      address = value;
    }
    function setPort(value) {
      if (!Number.isInteger(value) || value<0 || value>65535)
        fail('ArgumentOutOfRangeException','Port must be between 0 and 65535');
      port = value;
    }
    setAddress(typeof address==='number' || typeof address==='bigint' ? construct(address) : address);
    setPort(port);
    const result = Object.freeze({
      get Address(){ return address; }, set Address(value){ setAddress(value); },
      get Port(){ return port; }, set Port(value){ setPort(value); },
      get AddressFamily(){ return address.AddressFamily; },
      Equals:other=>endpoints.has(other) && other.Port===port && equals(address,other.Address),
      ToString:()=>address.AddressFamily===AddressFamily.InterNetworkV6 ?
        '['+address.ToString()+']:'+port : address.ToString()+':'+port
    });
    endpoints.add(result);
    registerFormatter(result, result.ToString);
    tag?.(result,'IPEndPoint','System.Net.IPEndPoint','EndPoint','System.Net.EndPoint');
    return result;
  }
  function parseEndpoint(text) {
    if (typeof text!=='string' || text.length>140 || /\s/.test(text)) return null;
    const colon = text.lastIndexOf(':');
    let port = 0;
    if (colon>=0 && (text.indexOf(':')===colon || text[colon-1]===']')) {
      const suffix = text.slice(colon+1);
      if (!/^\d+$/.test(suffix) || Number(suffix)>65535) return null;
      port = Number(suffix);
      text = text.slice(0,colon);
    }
    const data = parse(text);
    return data ? endpoint(create(data.bytes,data.scope),port) : null;
  }
  const IPEndPoint = Object.freeze({
    MinPort:0,MaxPort:65535,
    Parse(text) {
      if (text==null) fail('ArgumentNullException','Missing endpoint');
      return parseEndpoint(text) ?? fail('FormatException','Invalid IP endpoint');
    },
    TryParse(text,output) {
      if (!isReference(output) || output.modifier!=='out') throw new TypeError('Expected an out argument');
      const value = parseEndpoint(text);
      output.set(value);
      return value!==null;
    }
  });
  return {
    globals: { IPAddress,IPEndPoint,HttpStatusCode }, classes: { IPAddress: construct,IPEndPoint:endpoint },
    member(value,key) {
      if (value===HttpStatusCode && Object.hasOwn(value,key))
        return {type:statusType,constant:true,get:()=>value[key]};
    }
  };
}
