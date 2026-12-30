import { Thrown } from '../runtime/errors.js';

const entities = new Map([['amp','&'],['lt','<'],['gt','>'],['quot','"'],['apos',"'"]]);
const escapes = new Map([...entities].map(([key, value]) => [value, '&' + key + ';']));
const limit = 1048576;

function invalid(message = 'Invalid XML') {
  throw new Thrown({Name:'XmlException', Message:message});
}

function decode(source) {
  return source.replace(/&(?:([a-z]+|#\d+|#x[\da-fA-F]+);)?/g, (_, key) => {
    if (entities.has(key)) return entities.get(key);
    if (!key?.startsWith('#')) invalid('Unsupported entity');
    const code = key[1] === 'x' ? parseInt(key.slice(2),16) : Number(key.slice(1));
    if (!(code >= 32 || [9,10,13].includes(code)) || code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff) invalid();
    return String.fromCodePoint(code);
  });
}

// Preserve original SVG markup, including whitespace, prefixes and comments.
// Only edited attribute spans are replaced. No DOM, DTD, URLs or file access.
function parseDocument(source, tick) {
  if (typeof source !== 'string') invalid('Expected XML text');
  if (source.length > limit) throw new RangeError('XML length limit exceeded');
  const elements = [], spans = [], stack = [];
  let pos = 0, length = source.length;

  function scan(pattern) {
    pattern.lastIndex = pos;
    const match = pattern.exec(source);
    if (match) pos = pattern.lastIndex;
    return match?.[0];
  }
  function name() {
    return scan(/[\p{L}_][\p{L}\p{N}_.:-]*/uy) ?? invalid();
  }
  function attribute(start, raw) {
    const span = {start, end:start + raw.length, text:raw};
    spans.push(span);
    let value = decode(raw);
    function SetValue(next) {
      if (!['string','number','boolean'].includes(typeof next)) invalid('Expected a scalar attribute');
      const string = String(next);
      if (string.length > limit) throw new RangeError('XML length limit exceeded');
      const text = string.replace(/[&<>"']/g, c => escapes.get(c));
      const size = length - span.text.length + text.length;
      if (size > limit) throw new RangeError('XML length limit exceeded');
      length = size;
      value = string;
      span.text = text;
    }
    return Object.freeze({get Value() { return value; }, set Value(v) { SetValue(v); }, SetValue});
  }
  while (pos < source.length) {
    tick();
    if (scan(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>/y)) continue;
    if (stack.length && scan(/<!\[CDATA\[[\s\S]*?\]\]>/y)) continue;
    const text = scan(/[^<]+/y);
    if (text) {
      if (!stack.length && text.trim()) invalid();
      decode(text);
      continue;
    }
    if (scan(/<\//y)) {
      if (name() !== stack.pop() || !scan(/\s*>/y)) invalid();
      continue;
    }
    if (!scan(/</y) || (!stack.length && elements.length)) invalid();
    const tag = name(), attributes = new Map();
    const Name = Object.freeze({LocalName:tag.split(':').pop()});
    elements.push(Object.freeze({Name, Attribute: key => attributes.get(key) ?? null}));
    for (;;) {
      tick();
      const spaces = scan(/\s+/y);
      if (scan(/\/>/y)) break;
      if (scan(/>/y)) {
        stack.push(tag);
        if (stack.length > 128) throw new RangeError('XML depth limit exceeded');
        break;
      }
      if (!spaces) invalid();
      const key = name();
      if (attributes.has(key) || !scan(/\s*=\s*/y)) invalid();
      const start = pos + 1;
      const quoted = scan(/"[^"<]*"|'[^'<]*'/y) ?? invalid();
      attributes.set(key,attribute(start,quoted.slice(1,-1)));
    }
  }
  if (stack.length || !elements.length) invalid();
  return Object.freeze({
    Descendants: () => elements.slice(),
    ToString() {
      const parts = [];
      let from = 0;
      for (const {start,end,text} of spans) {
        tick();
        parts.push(source.slice(from,start),text);
        from = end;
      }
      return parts.join('') + source.slice(from);
    }
  });
}

export function xml({tick}) {
  return {globals: {XDocument:Object.freeze({Parse:source => parseDocument(source,tick)})}};
}
