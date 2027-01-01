import {inflate} from './inflate.js';

export const limit = 1048576;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
// DOS ZIP filenames use CP437 for the upper half of the byte range.
// Browser TextDecoder implementations do not include this code page.
const cp437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒ' +
  'áíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
  'αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

function entryName(raw,flags,tick) {
  // Some producers write UTF-8 without setting bit 11. Preserve those
  // names, but never reinterpret malformed explicitly UTF-8 filenames.
  try { return decoder.decode(raw); }
  catch { check(!(flags & 0x800)); }
  let name = '';
  for (const byte of raw) {
    tick();
    name += byte<128 ? String.fromCharCode(byte) : cp437[byte-128];
  }
  return name;
}

const table = Uint32Array.from({length:256},(_,i)=>{
  for (let b=0;b<8;b++) i = (i>>>1) ^ ((i&1) ? 0xedb88320 : 0);
  return i;
});
function checksum(bytes) {
  let crc = -1;
  for (const byte of bytes) crc = table[(crc^byte)&255] ^ (crc>>>8);
  return ~crc >>> 0;
}
function check(valid) {
  if (!valid) throw new SyntaxError('Invalid or unsupported ZIP archive');
}
export function readZip(bytes,tick) {
  check(bytes.length>=22 && bytes.length<=limit);
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const word = i=>view.getUint16(i,true), uint = i=>view.getUint32(i,true);
  let end = bytes.length-22;
  while (end>=0 && (uint(end)!==0x06054b50 || end+22+word(end+20)!==bytes.length)) end--;
  check(end>=0 && uint(end+4)===0);
  const count = word(end+10), start = uint(end+16);
  check(word(end+8)===count && count<=2048 && start+uint(end+12)===end);
  const entries = [];
  let pos = start, expanded = 0, packed = 0;
  for (let i=0;i<count;i++) {
    tick();
    check(pos+46<=end && uint(pos)===0x02014b50);
    const flags = word(pos+8), method = word(pos+10), crc = uint(pos+16);
    const length = uint(pos+20), size = uint(pos+24), n = word(pos+28), local = uint(pos+42);
    expanded += size;
    packed += length;
    check(expanded<=limit && packed<=limit && n>0 && n<=4096 && !(flags & ~0x80e) &&
      (method===0 || method===8) && !word(pos+34) && local+30<=start && uint(local)===0x04034b50);
    const next = pos+46+n+word(pos+30)+word(pos+32);
    check(next<=end && word(local+6)===flags && word(local+8)===method && word(local+26)===n);
    const data = local+30+n+word(local+28);
    check(data+length<=start);
    if (!(flags&8)) check(uint(local+14)===crc && uint(local+18)===length && uint(local+22)===size);
    const raw = bytes.subarray(pos+46,pos+46+n);
    check(raw.every((b,j)=>bytes[local+30+j]===b));
    const name = entryName(raw,flags,tick);
    const source = bytes.subarray(data,data+length);
    const content = method===8 ? inflate(source,size,tick) : source;
    check(content.length===size && checksum(content)===crc);
    entries.push({name,content});
    pos = next;
  }
  check(pos===end);
  return entries;
}

// Emit interoperable UTF-8 STORE entries. No opaque extra fields, device
// paths or external file permissions are copied into a new archive.
export function writeZip(entries,tick) {
  check(entries.length<=2048);
  let directory = 0, total = 22;
  const names = entries.map(({name,content})=>{
    const raw = encoder.encode(name);
    check(raw.length>0 && raw.length<=4096);
    directory += 30+raw.length+content.length;
    total += 76+2*raw.length+content.length;
    check(total<=limit);
    return raw;
  });
  const result = new Uint8Array(total), view = new DataView(result.buffer);
  const word = (i,n)=>view.setUint16(i,n,true), uint = (i,n)=>view.setUint32(i,n,true);
  let pos = 0, central = directory;
  entries.forEach(({content},i)=>{
    tick();
    const raw = names[i], crc = checksum(content);
    uint(pos,0x04034b50);
    uint(central,0x02014b50);
    word(central+4,20);
    for (const offset of [pos+4,central+6]) {
      word(offset,20);
      word(offset+2,0x800);
      word(offset+8,33);
      uint(offset+10,crc);
      uint(offset+14,content.length);
      uint(offset+18,content.length);
      word(offset+22,raw.length);
    }
    uint(central+42,pos);
    result.set(raw,central+46);
    result.set(raw,pos+30);
    result.set(content,pos+30+raw.length);
    pos += 30+raw.length+content.length;
    central += 46+raw.length;
  });
  uint(central,0x06054b50);
  word(central+8,entries.length);
  word(central+10,entries.length);
  uint(central+12,central-directory);
  uint(central+16,directory);
  return result;
}
