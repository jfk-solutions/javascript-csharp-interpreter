import { Thrown, makeException } from '../runtime/errors.js';
import { isSequence, iterate } from './sequence.js';

const entities = new Map([['amp','&'],['lt','<'],['gt','>'],['quot','"'],['apos',"'"]]);
const escapes = new Map([...entities].map(([key, value]) => [value, '&' + key + ';']));
const limit = 1048576;
const illegal = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u;
const xmlUri = 'http://www.w3.org/XML/1998/namespace';
const xmlnsUri = 'http://www.w3.org/2000/xmlns/';

function invalid(message = 'Invalid XML') {
  throw new Thrown({Name:'XmlException', Message:message});
}

function namespace(uri) {
  if (typeof uri !== 'string' || uri.includes('}') || illegal.test(uri)) invalid('Invalid XML namespace');
  return uri ? '{' + uri + '}' : '';
}

function xname(NamespaceName,LocalName) {
  return Object.freeze({
    NamespaceName,LocalName,
    get Namespace() { return namespace(NamespaceName); },
    ToString: () => namespace(NamespaceName) + LocalName,
  });
}

function named(key,expanded = false) {
  if (typeof key !== 'string') invalid('Invalid XML name');
  const end = expanded && key.startsWith('{') ? key.indexOf('}') : -1;
  const uri = end < 0 ? '' : key.slice(1,end);
  const local = key.slice(end+1);
  if (illegal.test(uri) || !/^[\p{L}_][\p{L}\p{N}\p{M}_.-]*$/u.test(local)) invalid('Invalid XML name');
  return xname(uri,local);
}

// Keep declarations local to the start tag. Prefixes resolve against ancestors
// without copying the complete in-scope namespace map for each descendant.
function declareNamespace(scope,prefix,uri) {
  if (prefix === 'xmlns' || uri === xmlnsUri || (prefix === 'xml') !== (uri === xmlUri) ||
      (prefix && !uri) || uri.includes('}')) invalid('Invalid XML namespace binding');
  scope.bindings.set(prefix,uri);
}

function resolve(scope,key,isAttribute) {
  const colon = key.indexOf(':');
  if (colon === -1 && isAttribute) return xname('',key);
  const prefix = colon === -1 ? '' : key.slice(0,colon);
  const local = key.slice(colon+1);
  if (prefix === 'xml') return xname(xmlUri,local);
  if (prefix === 'xmlns' && isAttribute) return xname(xmlnsUri,local);
  for (let frame = scope; frame; frame = frame.parent) {
    if (frame.bindings.has(prefix)) return xname(frame.bindings.get(prefix),local);
  }
  if (prefix) invalid('Undeclared XML namespace prefix');
  return xname('',local);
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
export function parseDocument(source, tick, directText, tagElement) {
  if (typeof source !== 'string') invalid('Expected XML text');
  if (source.length > limit) throw new RangeError('XML length limit exceeded');
  if (illegal.test(source)) invalid('Invalid XML character');
  const elements = [], spans = [], stack = [], textRuns = [];
  let pos = 0, length = source.length;

  // XmlSerializer needs the text directly inside each element. Preserve
  // those runs separately from descendant content and the original markup.
  function append(text) {
    if (!stack.length) return;
    textRuns.push(text);
    if (!directText) return;
    const element = stack.at(-1).element;
    directText.set(element,(directText.get(element) ?? '') + text);
  }
  // Every element refers to ranges in shared buffers. Descendant text and
  // edited attributes need not be duplicated for every ancestor.
  function finish(record) {
    record.end = elements.length;
    record.stop = pos;
    record.lastText = textRuns.length;
    record.lastSpan = spans.length;
  }
  function render(from,stop,first,last) {
    const parts = [];
    for (let i=first;i<last;i++) {
      tick();
      const {start,end,text} = spans[i];
      parts.push(source.slice(from,start),text);
      from = end;
    }
    return parts.join('') + source.slice(from,stop);
  }
  function scan(pattern) {
    pattern.lastIndex = pos;
    const match = pattern.exec(source);
    if (match) pos = pattern.lastIndex;
    return match?.[0];
  }
  function name() {
    return scan(/[\p{L}_][\p{L}\p{N}\p{M}_.-]*(?::[\p{L}_][\p{L}\p{N}\p{M}_.-]*)?/uy) ?? invalid();
  }
  function attribute(Name, start, raw, initial) {
    const span = {start, end:start + raw.length, text:raw};
    spans.push(span);
    let value = initial;
    function SetValue(next) {
      if (Name.NamespaceName === xmlnsUri || (!Name.NamespaceName && Name.LocalName === 'xmlns'))
        invalid('Namespace declarations are read-only');
      if (!['string','number','boolean'].includes(typeof next)) invalid('Expected a scalar attribute');
      const string = String(next);
      if (string.length > limit) throw new RangeError('XML length limit exceeded');
      if (illegal.test(string)) invalid('Invalid XML character');
      const text = string.replace(/[&<>"'\r\n\t]/g, c => escapes.get(c) ?? '&#x' + c.charCodeAt(0).toString(16).toUpperCase() + ';');
      const size = length - span.text.length + text.length;
      if (size > limit) throw new RangeError('XML length limit exceeded');
      length = size;
      value = string;
      span.text = text;
    }
    return Object.freeze({Name, get Value() { return value; }, set Value(v) { SetValue(v); }, SetValue});
  }
  function select(record, tag, direct, first = false) {
    const filter = tag === undefined ? null : named(tag,true);
    const result = [];
    for (let i = record.index + 1; i < record.end; i++) {
      tick();
      const node = elements[i];
      const {LocalName,NamespaceName} = node.element.Name;
      if ((!direct || node.depth === record.depth + 1) &&
          (!filter || (LocalName === filter.LocalName && NamespaceName === filter.NamespaceName))) {
        if (first) return node.element;
        result.push(node.element);
      }
    }
    return first ? null : result;
  }
  while (pos < source.length) {
    tick();
    if (scan(/<!--(?:[^-]|-(?!-))*-->|<\?[\s\S]*?\?>/y)) continue;
    const cdata = stack.length && scan(/<!\[CDATA\[[\s\S]*?\]\]>/y);
    if (cdata) { append(cdata.slice(9,-3)); continue; }
    const text = scan(/[^<]+/y);
    if (text) {
      if ((!stack.length && text.trim()) || text.includes(']]>')) invalid();
      append(decode(text));
      continue;
    }
    if (scan(/<\//y)) {
      const record = stack.pop();
      if (name() !== record?.tag || !scan(/\s*>/y)) invalid();
      finish(record);
      continue;
    }
    if (!scan(/</y) || (!stack.length && elements.length)) invalid();
    if (directText && elements.length >= 16384) throw new RangeError('XML object graph limit exceeded');
    const startTag = pos-1;
    const tag = name(), pending = new Map(), attributes = new Map();
    const scope = {parent:stack.at(-1)?.scope, bindings:new Map()};
    const record = {tag,scope,index:elements.length,depth:stack.length,
      firstText:textRuns.length,firstSpan:spans.length};
    elements.push(record);
    for (;;) {
      tick();
      const spaces = scan(/\s+/y);
      if (scan(/\/>/y)) break;
      if (scan(/>/y)) {
        stack.push(record);
        if (stack.length > 128) throw new RangeError('XML depth limit exceeded');
        break;
      }
      if (!spaces) invalid();
      const key = name();
      if (pending.has(key) || !scan(/\s*=\s*/y)) invalid();
      const start = pos + 1;
      const quoted = scan(/"[^"<]*"|'[^'<]*'/y) ?? invalid();
      const raw = quoted.slice(1,-1), value = decode(raw.replace(/\r\n|[\r\n\t]/g,' '));
      pending.set(key,{start,raw,value});
      if (key === 'xmlns') declareNamespace(scope,'',value);
      if (key.startsWith('xmlns:')) declareNamespace(scope,key.slice(6),value);
    }
    // Namespace declarations apply to the entire start tag, even attributes
    // appearing earlier. Distinct prefixes can resolve to the same name.
    for (const [key,{start,raw,value}] of pending) {
      const Name = resolve(scope,key,true);
      if (!attributes.has(Name.NamespaceName)) attributes.set(Name.NamespaceName,new Map());
      const group = attributes.get(Name.NamespaceName);
      if (group.has(Name.LocalName)) invalid('Duplicate XML attribute');
      group.set(Name.LocalName,attribute(Name,start,raw,value));
    }
    record.element = Object.freeze({
      Name:resolve(scope,tag,false),
      get Value() {
        const parts = [];
        for (let i=record.firstText;i<record.lastText;i++) { tick(); parts.push(textRuns[i]); }
        return parts.join('');
      },
      ToString:()=>render(startTag,record.stop,record.firstSpan,record.lastSpan),
      Attribute(key) {
        const {NamespaceName,LocalName} = named(key,true);
        return attributes.get(NamespaceName)?.get(LocalName) ?? null;
      },
      Descendants: key => select(record,key,false),
      Elements: key => select(record,key,true),
      Element: key => select(record,key,true,true),
    });
    if (stack.at(-1) !== record) finish(record);
    tagElement?.(record.element);
  }
  if (stack.length || !elements.length) invalid();
  return Object.freeze({
    Root: elements[0].element,
    Descendants: key => select({index:-1,end:elements.length},key,false),
    ToString:()=>render(0,source.length,0,spans.length)
  });
}

export function xml(runtime) {
  const {tick} = runtime;
  function parse(source) {
    const doc = parseDocument(source,tick,undefined,
      node=>runtime.tag?.(node,'XElement','System.Xml.Linq.XElement','XContainer','XNode'));
    runtime.tag?.(doc,'XDocument','System.Xml.Linq.XDocument','XContainer','XNode');
    return doc;
  }
  function load(path) {
    // Namespace factories can run in either order. Resolve the session's
    // virtual reader at invocation so later writes are visible as well.
    if (!runtime.readVirtualText)
      throw new Thrown(makeException('NotSupportedException','XML loading requires mounted virtual files.'));
    if (path == null) throw new Thrown(makeException('ArgumentNullException','Missing virtual XML path.',null,'uri'));
    if (arguments.length !== 1 || typeof path !== 'string')
      throw new TypeError('Expected a virtual XML path');
    return parse(runtime.readVirtualText(path));
  }
  const nodes = new WeakMap(), declarations = new WeakSet();
  function scalar(value) {
    if (!['boolean','string','number'].includes(typeof value)) invalid('Expected XML text or node');
    const text = String(value);
    if (text.length > limit) throw new RangeError('XML length limit exceeded');
    if (illegal.test(text)) invalid('Invalid XML character');
    return text;
  }
  function XAttribute(key,value) {
    const Name = named(key);
    let text = scalar(value);
    function SetValue(v) { text = scalar(v); }
    const node = Object.freeze({
      Name,SetValue,get Value() { return text; },set Value(v) { SetValue(v); },
      ToString() {
        const encoded = text.replace(/[&<>"\r\n\t]/g,c=>escapes.get(c) ?? '&#x' + c.charCodeAt(0).toString(16).toUpperCase() + ';');
        if (encoded.length + key.length + 3 > limit) throw new RangeError('XML length limit exceeded');
        return key + '="' + encoded + '"';
      }
    });
    nodes.set(node,{key,attribute:true});
    return node;
  }
  function XDeclaration(Version,Encoding,Standalone) {
    const node = Object.freeze({Version,Encoding,Standalone});
    declarations.add(node);
    return node;
  }
  function render(root) {
    const parts = [];
    let size = 0;
    function append(text) {
      size += text.length;
      if (size > limit) throw new RangeError('XML length limit exceeded');
      parts.push(text);
    }
    function write(node,depth,inheritedNamespace = '') {
      tick();
      if (depth > 128) throw new RangeError('XML depth limit exceeded');
      if (typeof node === 'string') {
        append(node.replace(/[&<>]/g,c=>escapes.get(c)));
        return;
      }
      const {key,children,attributes} = nodes.get(node);
      if (!key) { if (children.length) write(children[0],depth); return; }
      const {LocalName,NamespaceName} = node.Name;
      append('<' + LocalName);
      for (const attr of attributes.values()) { tick(); append(' ' + attr.ToString()); }
      if (NamespaceName !== inheritedNamespace && !attributes.has('xmlns'))
        append(' ' + XAttribute('xmlns',NamespaceName).ToString());
      if (!children.length) { append(' />'); return; }
      append('>');
      const block = children.every(child=>typeof child !== 'string');
      for (const child of children) {
        if (block) append('\n' + '  '.repeat(depth+1));
        write(child,depth+1,NamespaceName);
      }
      if (block) append('\n' + '  '.repeat(depth));
      append('</' + LocalName + '>');
    }
    write(root,0);
    return parts.join('');
  }
  function container(key,content) {
    const children = [], attributes = new Map(), record = {key,children,attributes};
    const isDocument = key === null;
    function add(item,depth = 0) {
      tick();
      if (depth > 128) throw new RangeError('XML depth limit exceeded');
      if (item == null) return;
      if (typeof item !== 'string' && isSequence(item)) {
        for (const child of iterate(item,tick)) add(child,depth+1);
        return;
      }
      const meta = nodes.get(item);
      if (meta?.attribute) {
        if (isDocument || attributes.has(meta.key)) invalid('Duplicate or misplaced XML attribute');
        attributes.set(meta.key,item);
      } else if (meta) {
        if (!meta.key || (isDocument && children.length)) invalid('Invalid XML root');
        if (meta.parent) invalid('XML node already has a parent');
        for (let parent = record; parent; parent = parent.parent) {
          tick();
          if (parent === meta) invalid('Cyclic XML content');
        }
        meta.parent = record;
        children.push(item);
      } else {
        if (isDocument) invalid('Expected a root element');
        children.push(scalar(item));
      }
    }
    function select(filter,recursive) {
      const output = [];
      function walk(items,depth) {
        if (depth > 128) throw new RangeError('XML depth limit exceeded');
        for (const child of items) {
          tick();
          if (typeof child === 'string') continue;
          const meta = nodes.get(child);
          if (filter === undefined || meta.key === filter) output.push(child);
          if (recursive) walk(meta.children,depth+1);
        }
      }
      walk(children,0);
      return output;
    }
    const common = {
      Add:item=>add(item), ToString:()=>render(node), Descendants:name=>select(name,true),
      Elements:name=>select(name,false), Element:name=>select(name,false)[0] ?? null,
    };
    const node = Object.freeze(isDocument ? {
      ...common, Declaration:declarations.has(content[0]) ? content.shift() : null,
      get Root() { return children[0] ?? null; },
    } : {...common,Name:named(key,true),Attribute:name=>attributes.get(name) ?? null});
    nodes.set(node,record);
    for (const item of content) add(item);
    return node;
  }
  return {
    globals: {
      XDocument:Object.freeze({Parse:parse,Load:load}),
      XElement:Object.freeze({Parse:source=>parse(source).Root,Load:(...args)=>load(...args).Root}),
      XNamespace:Object.freeze({Get:namespace,None:'',Xml:namespace(xmlUri),Xmlns:namespace(xmlnsUri)}),
    },
    convert(value,type) {
      if (typeof value !== 'string' || !['XNamespace','System.Xml.Linq.XNamespace'].includes(type)) return;
      return value.startsWith('{') && value.endsWith('}') ? value : namespace(value);
    },
    classes:{XDeclaration,XAttribute,XElement:(name,...content)=>container(name,content),
      XDocument:(...content)=>container(null,content)},
  };
}
