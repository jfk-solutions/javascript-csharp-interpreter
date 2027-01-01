// Raw DEFLATE blocks inside a ZIP entry. The caller budgets the total decoded
// size up front. Never grow the buffer based on the input stream.
export function inflate(input,size,tick) {
  const output = new Uint8Array(size);
  let cursor = 0, bit = 0;
  function invalid() { throw new SyntaxError('Invalid DEFLATE data'); }
  function read(count) {
    const pos = bit >>> 3, shift = bit & 7;
    bit += count;
    if (bit > input.length * 8) invalid();
    const word = input[pos] | input[pos+1]<<8 | input[pos+2]<<16;
    return (word >>> shift) & ((1<<count)-1);
  }
  // Canonical codes of one length form a contiguous interval.
  function decoder(lengths,complete = false) {
    const counts = new Uint16Array(16), symbols = [], first = [], offset = [];
    let max = 0;
    for (const length of lengths) if (length) { counts[length]++; max = Math.max(max,length); }
    let code = 0;
    for (let n=1;n<=max;n++) {
      first[n] = code;
      offset[n] = symbols.length-code;
      for (let i=0;i<lengths.length;i++) if (lengths[i]===n) symbols.push(i);
      code += counts[n];
      if (code > 1<<n) invalid();
      code *= 2;
    }
    if ((complete || max>1) && code !== 2<<max) invalid();
    return ()=>{
      let value = 0;
      for (let n=1;n<=max;n++) {
        value = value*2 + read(1);
        if (value >= first[n] && value < first[n]+counts[n]) return symbols[offset[n]+value];
      }
      invalid();
    };
  }
  function dynamic() {
    const literals = read(5)+257, distances = read(5)+1, count = read(4)+4;
    if (literals>286 || distances>30) invalid();
    const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
    const lengths = new Uint8Array(19);
    for (let i=0;i<count;i++) lengths[order[i]] = read(3);
    const next = decoder(lengths,true), codes = [];
    while (codes.length < literals+distances) {
      const symbol = next();
      if (symbol<16) codes.push(symbol);
      else {
        if (symbol===16 && !codes.length) invalid();
        const repeat = symbol===16 ? 3+read(2) : symbol===17 ? 3+read(3) : 11+read(7);
        const value = symbol===16 ? codes.at(-1) : 0;
        for (let i=0;i<repeat;i++) codes.push(value);
      }
    }
    if (codes.length!==literals+distances || !codes[256]) invalid();
    return [decoder(codes.slice(0,literals)),decoder(codes.slice(literals))];
  }
  let last, fixed;
  do {
    tick();
    last = read(1);
    const mode = read(2);
    if (mode===3) invalid();
    if (mode===0) {
      bit = (bit+7)&~7;
      const length = read(16);
      if ((length ^ read(16))!==65535 || cursor+length>size || bit+length*8>input.length*8) invalid();
      output.set(input.subarray(bit/8,bit/8+length),cursor);
      bit += length*8;
      cursor += length;
      continue;
    }
    if (mode===1 && !fixed) fixed = [
      decoder(Array.from({length:288},(_,i)=>i<144 ? 8 : i<256 ? 9 : i<280 ? 7 : 8)),
      decoder(Array(32).fill(5))
    ];
    const [literal,distance] = mode===1 ? fixed : dynamic();
    for (;;) {
      if (!(cursor & 255)) tick();
      const code = literal();
      if (code===256) break;
      if (cursor>=size || code>285) invalid();
      if (code<256) { output[cursor++] = code; continue; }
      const n = code-257, extra = (n>>2)-1;
      const length = n<8 ? n+3 : n===28 ? 258 : 3+((4+(n&3))<<extra)+read(extra);
      const d = distance(), bits = (d>>1)-1;
      if (d>=30) invalid();
      const back = d<4 ? d+1 : 1+((2+(d&1))<<bits)+read(bits);
      if (back>cursor || cursor+length>size) invalid();
      for (let i=0;i<length;i++) { output[cursor] = output[cursor-back]; cursor++; }
    }
  } while (!last);
  if (cursor!==size || Math.ceil(bit/8)!==input.length) invalid();
  return output;
}
