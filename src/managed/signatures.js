// ECMA-335 II.23.2. The caller has already removed the #Blob heap length.
const types = new Map([
  [0x01,'void'],[0x02,'bool'],[0x08,'int'],[0x09,'uint'],
  [0x0a,'long'],[0x0b,'ulong'],[0x0d,'double'],[0x0e,'string']
]);

function decode(blob,method) {
  if (!(blob instanceof Uint8Array)) throw new TypeError('Expected a managed signature blob');
  let cursor=0;
  function read() {
    const byte=blob[cursor++];
    if (byte===undefined) throw new SyntaxError('Truncated managed signature');
    return byte;
  }
  function type(allowVoid=false) {
    const name=types.get(read());
    if (!name || name==='void' && !allowVoid) throw new TypeError('Unsupported managed signature type');
    return name;
  }

  // An exact DEFAULT header excludes HASTHIS, EXPLICITTHIS, GENERIC and VARARG.
  if (read()!==(method ? 0x00 : 0x07)) throw new TypeError('Unsupported managed signature header');
  let count=read();
  // Validate the encoding before applying execution limits. A loader may
  // skip unsupported members, but must not silently skip a corrupt blob.
  if (count>=0xe0) throw new SyntaxError('Invalid managed signature count');
  if (count>=0xc0) {
    count=((count & 0x1f)<<24) | (read()<<16) | (read()<<8) | read();
    if (count<0x4000) throw new SyntaxError('Noncanonical managed signature count');
  } else if (count>=0x80) {
    count=((count & 0x3f)<<8) | read();
    if (count<128) throw new SyntaxError('Noncanonical managed signature count');
  }
  if (count+(method ? 1 : 0)>blob.length-cursor) throw new SyntaxError('Truncated managed signature');
  if (count>(method ? 64 : 256)) throw new TypeError('Managed signature count limit exceeded');
  const result=method ? type(true) : undefined;
  const entries=[];
  for (let i=0;i<count;i++) entries.push(type());
  if (cursor!==blob.length) throw new SyntaxError('Trailing managed signature data');
  return method ? {parameters:entries,result} : entries;
}

export function methodSignature(blob) { return decode(blob,true); }
export function localSignature(blob) { return decode(blob,false); }
