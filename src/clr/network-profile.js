// Copy only known data fields, without enumerating arbitrary host members.
function field(value, name, fallback) {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (descriptor && !('value' in descriptor)) throw new TypeError('Expected network interface data');
  return descriptor?.value === undefined ? fallback : descriptor.value;
}

function text(value, limit, name) {
  if (typeof value !== 'string' || value.length > limit)
    throw new TypeError('Invalid network interface ' + name);
  return value;
}

function number(value, name, fallback, max) {
  const n = field(value, name, fallback);
  if (!Number.isSafeInteger(n) || n < 0 || n > max)
    throw new RangeError('Invalid network interface ' + name);
  return n;
}

function snapshot(items, convert) {
  if (!Array.isArray(items) || items.length > 64)
    throw new TypeError('Expected a network interface array of at most 64 items');
  const result = [];
  for (let i = 0; i < items.length; i++) result.push(convert(field(items, i)));
  return Object.freeze(result);
}

export function captureNetworkInterfaces(value) {
  if (value === undefined) return;
  return snapshot(value, adapter => {
    if (!adapter || typeof adapter !== 'object' || Array.isArray(adapter))
      throw new TypeError('Expected network interface data');
    const physical = text(field(adapter, 'physicalAddress', ''), 192, 'physicalAddress');
    if (!/^(?:[0-9a-f]{2})*$|^[0-9a-f]{2}(?:-[0-9a-f]{2})+$|^[0-9a-f]{2}(?::[0-9a-f]{2})+$/i.test(physical))
      throw new TypeError('Invalid network interface physicalAddress');
    return Object.freeze({
      id: text(field(adapter, 'id'), 1024, 'id'),
      name: text(field(adapter, 'name'), 1024, 'name'),
      description: text(field(adapter, 'description', ''), 4096, 'description'),
      networkInterfaceType: number(adapter, 'networkInterfaceType', 1, 2147483647),
      operationalStatus: number(adapter, 'operationalStatus', 4, 7),
      speed: number(adapter, 'speed', 0, Number.MAX_SAFE_INTEGER),
      physicalAddress: physical.replace(/[:-]/g, '').toUpperCase(),
      addresses: snapshot(field(adapter, 'addresses', []), item => text(item, 128, 'address'))
    });
  });
}
