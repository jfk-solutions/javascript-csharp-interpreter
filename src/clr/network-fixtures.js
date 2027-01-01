// Capture configuration without importing the optional networking modules.
// Only known own data properties participate; host accessors are never read.
function field(item,key,fallback) {
  const slot = Object.getOwnPropertyDescriptor(item,key);
  if (slot && !Object.hasOwn(slot,'value')) throw new TypeError('Expected network fixture data');
  return slot?.value === undefined ? fallback : slot.value;
}

function snapshot(items,read) {
  if (items === undefined) return;
  if (!Array.isArray(items) || items.length>256)
    throw new TypeError('Expected at most 256 network fixtures');
  const results = [];
  for (let i=0;i<items.length;i++) {
    const item = field(items,i);
    if (!item || typeof item!=='object' || Array.isArray(item)) throw new TypeError('Invalid network fixture');
    results.push(Object.freeze(read(item)));
  }
  return Object.freeze(results);
}

function text(value) {
  if (typeof value!=='string' || !value || value.length>255 || /[\s\0]/.test(value))
    throw new TypeError('Invalid network fixture host or address');
  return value;
}

export function captureVirtualPing(items) {
  const hosts = new Set();
  return snapshot(items,item=>{
    const host = text(field(item,'host')).toLowerCase();
    if (hosts.has(host)) throw new TypeError('Duplicate virtual ping host');
    hosts.add(host);
    const status = field(item,'status',0), roundtripTime = field(item,'roundtripTime',0);
    if (!Number.isInteger(status) || status < -1 || status>2147483647 ||
        !Number.isInteger(roundtripTime) || roundtripTime<0 || roundtripTime>2147483647)
      throw new RangeError('Invalid virtual ping status or roundtrip time');
    const address = field(item,'address',status===0 ? host : undefined);
    return {host,status,roundtripTime,address:address===undefined ? undefined : text(address)};
  });
}

export function captureVirtualTcpListeners(items) {
  return snapshot(items,item=>{
    const address = text(field(item,'address'));
    const port = field(item,'port');
    if (!Number.isInteger(port) || port<0 || port>65535) throw new RangeError('Invalid virtual listener port');
    return {address,port};
  });
}
