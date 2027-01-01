// ECMA-335 II.24.2. The metadata reader owns the stream buffers. Blobs are
// bounded views into those buffers, not copies of potentially shared payloads.
const stringLimit = 1024 * 1024;
const decodeLimit = 16 * stringLimit;
const entryLimit = 100000;
const empty = new Uint8Array();
const utf8 = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const utf16 = new TextDecoder('utf-16le',{fatal:true,ignoreBOM:true});

function heap(streams,name) {
  const bytes = streams.get(name);
  if (bytes===undefined) return empty;
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected managed '+name+' heap bytes');
  if (bytes.length && bytes[0]!==0) throw new RangeError('Invalid managed '+name+' heap origin');
  return bytes;
}

function checkIndex(bytes,index) {
  if (!Number.isSafeInteger(index) || index<0 || index>=bytes.length)
    throw new RangeError('Invalid managed heap index');
}

// Compressed unsigned lengths have exactly one valid encoding per length.
function payload(bytes,index) {
  checkIndex(bytes,index);
  const first = bytes[index];
  if (first>=0xe0) throw new RangeError('Invalid managed heap compressed length');
  const width = first<0x80 ? 1 : first<0xc0 ? 2 : 4;
  const start = index+width;
  if (start>bytes.length) throw new RangeError('Truncated managed heap compressed length');
  let length = first & (width===1 ? 0x7f : width===2 ? 0x3f : 0x1f);
  for (let i=index+1;i<start;i++) length = length*256+bytes[i];
  if (width===2 && length<0x80 || width===4 && length<0x4000)
    throw new RangeError('Overlong managed heap compressed length');
  if (length>bytes.length-start) throw new RangeError('Truncated managed heap payload');
  return bytes.subarray(start,start+length);
}

export function readHeaps(streams) {
  const strings = heap(streams,'#Strings');
  const blobs = heap(streams,'#Blob');
  const users = heap(streams,'#US');
  const names = new Map(), literals = new Map();
  let remaining = decodeLimit;
  // #Strings permits suffix sharing. Charge even failed scans and decodes
  // so many distinct offsets into one long name cannot cause quadratic work.
  function charge(count) {
    if (count>remaining) throw new RangeError('Managed heap decoding limit exceeded');
    remaining -= count;
  }
  function string(index) {
    if (index===0) return '';
    if (names.has(index)) return names.get(index);
    checkIndex(strings,index);
    if (names.size>=entryLimit || !remaining) throw new RangeError('Managed heap decoding limit exceeded');
    const scan = strings.subarray(index,index+Math.min(stringLimit+1,remaining));
    const length = scan.indexOf(0);
    charge(length<0 ? scan.length : length+1);
    if (length<0) throw new RangeError('Unterminated or oversized managed #Strings entry');
    const value = utf8.decode(scan.subarray(0,length));
    names.set(index,value);
    return value;
  }
  function userString(index) {
    if (index===0) return '';
    if (literals.has(index)) return literals.get(index);
    if (literals.size>=entryLimit) throw new RangeError('Managed heap decoding limit exceeded');
    const data = payload(users,index);
    // The compressed byte count includes one terminal flag, not a UTF-16 NUL.
    if (data.length%2!==1 || data.length>2*stringLimit+1 || data[data.length-1]>1)
      throw new RangeError('Invalid managed #US entry');
    charge(data.length);
    const value = utf16.decode(data.subarray(0,-1));
    literals.set(index,value);
    return value;
  }
  return {string,blob:index=>index===0 ? empty : payload(blobs,index),userString};
}
