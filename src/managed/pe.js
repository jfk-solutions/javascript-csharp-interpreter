// PE/COFF optional header and CLI metadata root (ECMA-335 II.24 and II.25).
// Treat RVAs as offsets into bounded file data only. No native image loading,
// executable memory, import binding or zero-filled virtual sections.
function check(ok,what) {
  if (!ok) throw new SyntaxError('Invalid managed PE: '+what);
}

function disjoint(start,size,entries) {
  return !size || entries.every(e=>!e.size || start+size<=e.start || e.start+e.size<=start);
}

function metadataStreams(bytes) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const u32 = i=>view.getUint32(i,true);
  check(bytes.length>=20 && u32(0)===0x424a5342,'metadata signature');
  const length = u32(12);
  check(length>0 && length%4===0 && 20+length<=bytes.length &&
    bytes[15+length]===0,'metadata version');
  let at = 16+length;
  const count = view.getUint16(at+2,true);
  check(count>0 && count<=64,'metadata stream count');
  at += 4;
  const streams = new Map(), ranges = [];
  for (let i=0;i<count;i++) {
    check(at+12<=bytes.length,'truncated metadata stream header');
    const start = u32(at), size = u32(at+4);
    check(start%4===0 && start+size<=bytes.length && disjoint(start,size,ranges),
      'metadata stream range');
    const nameStart = at+8;
    at = nameStart;
    while (at<bytes.length && at-nameStart<32 && bytes[at]!==0) {
      check(bytes[at]>=32 && bytes[at]<=126,'metadata stream name');
      at++;
    }
    check(at<bytes.length && at>nameStart && at-nameStart<32,'unterminated metadata stream name');
    const name = String.fromCharCode(...bytes.subarray(nameStart,at));
    check(!streams.has(name),'duplicate metadata stream');
    at = Math.ceil((at+1)/4)*4;
    ranges.push({start,size});
    streams.set(name,bytes.subarray(start,start+size));
  }
  check(at<=bytes.length && ranges.every(r=>!r.size || r.start>=at),'metadata stream overlaps headers');
  check(streams.has('#~')!==streams.has('#-') && (streams.get('#~') ?? streams.get('#-')).length>=24,
    'missing or invalid metadata tables');
  return streams;
}

export function readPE(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected managed PE bytes');
  const length = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'byteLength').get.call(bytes);
  if (length>16*1024*1024) throw new RangeError('Managed PE size limit exceeded');
  check(length>=64,'truncated DOS header');
  const image = new Uint8Array(bytes);
  const view = new DataView(image.buffer);
  const u16 = i=>view.getUint16(i,true), u32 = i=>view.getUint32(i,true);
  const pe = u32(60), optional = pe+24;
  check(u16(0)===0x5a4d && pe>=64 && optional+2<=length && u32(pe)===0x4550,'PE signature');
  const count = u16(pe+6), table = optional+u16(pe+20);
  check(count>0 && count<=96 && table+40*count<=length,'section table');
  const magic = u16(optional);
  check(magic===0x10b || magic===0x20b,'optional header format');
  const directories = optional+(magic===0x10b ? 96 : 112);
  check(directories<=table && u32(directories-4)>=15 &&
    directories+8*u32(directories-4)<=table,'CLI data directory');
  const headers = u32(optional+60), imageSize = u32(optional+56);
  check(headers>=table+40*count && headers<=length,'header size');
  const sections = [], raw = [];
  for (let i=0;i<count;i++) {
    const at = table+40*i;
    const start = u32(at+12), size = u32(at+16), offset = u32(at+20);
    const span = Math.max(size,u32(at+8));
    check(start>=headers && start+span<=imageSize && disjoint(start,span,sections),
      'overlapping or invalid section RVA');
    check(!size || offset>=headers && offset+size<=length && disjoint(offset,size,raw),
      'overlapping or truncated section data');
    sections.push({start,size:span,offset,rawSize:size});
    raw.push({start:offset,size});
  }
  function section(rva) {
    check(Number.isInteger(rva) && rva>0 && rva<=0xffffffff,'section RVA');
    const part = sections.find(s=>rva>=s.start && rva<s.start+s.rawSize);
    check(part,'unmapped section RVA');
    return image.subarray(part.offset+(rva-part.start),part.offset+part.rawSize);
  }
  function directory(at,min) {
    const rva = u32(at), size = u32(at+4);
    const data = section(rva);
    check(size>=min && size<=data.length,'truncated CLI directory');
    return data.subarray(0,size);
  }
  const cli = directory(directories+14*8,72);
  const c = cli.byteOffset;
  check(u32(c)===72,'CLI header size');
  const flags = u32(c+16);
  check((flags&1) && !(flags&0x10),'expected IL-only assembly without a native entry point');
  // Code manager, vtable fixups, export jumps and managed native header.
  for (let at=c+40;at<c+72;at+=4)
    check(!u32(at),'native or mixed-mode assembly');
  const data = directory(c+8,20);
  check(disjoint(data.byteOffset,data.length,[{start:c,size:cli.length}]),'overlapping CLI metadata');
  for (const at of [c+24,c+32])
    if (u32(at) || u32(at+4)) directory(at,1);
  return {streams:metadataStreams(data),section};
}
