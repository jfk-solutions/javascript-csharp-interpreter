// Shared by engine snapshots and the standalone virtual-files example.
// Never access metadata through a getter or retain the caller's object.
export function captureFileData(value) {
  if (value === undefined || typeof value === 'string') return value;
  if (value instanceof Uint8Array) {
    if (value.byteLength>1048576) throw new RangeError('Virtual file too large');
    return new Uint8Array(value);
  }
  if (!value || typeof value !== 'object' ||
      ![null,Object.prototype].includes(Object.getPrototypeOf(value)))
    throw new TypeError('Expected file text or byte length metadata');
  const byteLength = Object.getOwnPropertyDescriptor(value,'byteLength')?.value;
  if (!Number.isSafeInteger(byteLength) || byteLength < 0)
    throw new TypeError('Expected a nonnegative safe integer for virtual file byteLength');
  return Object.freeze({byteLength});
}
