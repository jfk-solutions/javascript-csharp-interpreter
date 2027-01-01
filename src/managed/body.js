// ECMA-335 II.25.4. The view starts at the method RVA and may also contain
// trailing padding or further methods. Copy only the declared instruction bytes.
export function methodBody(section) {
  if (!(section instanceof Uint8Array)) throw new TypeError('Expected method section bytes');
  if (!section.length) throw new RangeError('Truncated method header');

  let headerSize, size, maxStack, localsToken;
  switch (section[0] & 3) {
    case 2:
      headerSize = 1;
      size = section[0] >>> 2;
      maxStack = 8;
      localsToken = 0;
      break;
    case 3: {
      headerSize = 12;
      if (section.length < headerSize) throw new RangeError('Truncated fat method header');
      const view = new DataView(section.buffer,section.byteOffset,headerSize);
      const header = view.getUint16(0,true);
      if ((header >>> 12) !== 3) throw new Error('Unsupported fat method header size');
      if (header & 0x08) throw new Error('Unsupported method sections or exception handlers');
      if (header & ~0x3013) throw new Error('Unsupported method header flags');
      maxStack = view.getUint16(2,true);
      size = view.getUint32(4,true);
      localsToken = view.getUint32(8,true);
      if (maxStack > 256) throw new RangeError('Method stack limit exceeded');
      if (localsToken) {
        if (!(header & 0x10)) throw new Error('Unsupported uninitialized method locals');
        // A non-null StandAloneSig token must name a nonzero row. The
        // metadata reader checks that the row exists and describes locals.
        if (localsToken >>> 24 !== 0x11 || !(localsToken & 0xffffff))
          throw new Error('Invalid method locals signature token');
      }
      break;
    }
    default: throw new Error('Invalid method header format');
  }
  if (!size) throw new Error('Empty method body');
  if (size > 128*1024) throw new RangeError('Method code size limit exceeded');
  if (size > section.length - headerSize) throw new RangeError('Truncated method body');
  const code = new Uint8Array(section.subarray(headerSize,headerSize+size));
  return {code,maxStack,localsToken};
}
