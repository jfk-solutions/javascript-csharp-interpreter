import { tokenize } from './language/lexer.js';
import { expressions } from './language/expressions.js';
import { statements } from './language/statements.js';
import { declarations } from './language/declarations.js';
import { queryKeyword } from './language/query.js';
import { compilation } from './language/compilation.js';
import { lineMap } from './language/line-map.js';
import { callerMemberName } from './language/caller-names.js';

const reserved = new Set(('return if else while for foreach do break continue goto switch case try catch finally throw lock unsafe using namespace class struct interface delegate new true false null as is out ref in default typeof sizeof stackalloc public private protected internal static abstract sealed override const enum operator params readonly this').split(' '));

// Match the lexer's physical line endings. Columns count UTF-16 code units.
function sourcePositions(text) {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|[\r\n\u0085\u2028\u2029]/g))
    starts.push(match.index + match[0].length);
  return offset => {
    let lo = 0, hi = starts.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid;
    }
    return {line:lo + 1,column:offset - starts[lo] + 1};
  };
}

// Resolve ownership after partial declarations and file scopes are merged.
// Store only the diagnostic fields so a thrown error retains no syntax tree.
function labelLocations(classes) {
  const seen = new WeakSet();
  // Flat pairs avoid allocating an array and a list of entries at every
  // syntax node. The same work stack can serve all members in one unit.
  const pending = [];
  for (const cls of classes) {
    const className = [cls.namespace,cls.declaringType,cls.name].filter(Boolean).join('.');
    for (const member of [...cls.methods,...cls.fields]) {
      const sourcePath = member.sourcePath ?? null;
      const memberName = callerMemberName(cls, member);
      pending.push(member,member.name);
      while (pending.length) {
        const owner = pending.pop(), node = pending.pop();
        if (Array.isArray(node)) {
          for (const item of node) if (item && typeof item === 'object') pending.push(item,owner);
          continue;
        }
        if (seen.has(node)) continue;
        seen.add(node);
        const methodName = node.kind === 'function' ? node.name : owner;
        if (node.location) node.location = {...node.location,sourcePath,className,methodName};
        if (node.callerLocation) {
          node.callerLocation.memberName = memberName;
          node.callerLocation.sourcePath ??= sourcePath ?? '';
        }
        for (const key of Object.keys(node)) {
          const value = node[key];
          if (key !== 'location' && key !== 'callerLocation' && key !== 'lexical' && value && typeof value === 'object')
            pending.push(value,methodName);
        }
      }
    }
  }
}

// Label before merging partial declarations so each call keeps its own
// file's symbols. Async evaluation copies nodes with object spread.
function labelConditionalCalls(unit, symbols) {
  const pending = [unit], seen = new WeakSet();
  while (pending.length) {
    const node = pending.pop();
    if (seen.has(node)) continue;
    seen.add(node);
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (value && typeof value === 'object') pending.push(value);
    }
    if (node.kind === 'call') node.conditionalSymbols = symbols;
  }
}

export function parse(source, symbols, retainTupleNames = false, diagnostics = false, analysis) {
  let remaining = 100000;
  // An attribute in one source file can affect call sites in every file.
  // Avoid retaining source text in ordinary projects and public parse results.
  let callers = false, conditional = false;
  function checkAttributes(text) {
    if (typeof text !== 'string') return;
    // Escapes and ignored format characters can hide either attribute.
    if (/\\[uU]|\p{Cf}/u.test(text)) callers = conditional = true;
    callers ||= /Caller(?:ArgumentExpression|FilePath|MemberName|LineNumber)/.test(text);
    conditional ||= text.includes('Conditional');
  }
  if (retainTupleNames && !analysis) {
    if (Array.isArray(source)) {
      for (const file of source) {
        checkAttributes(file?.source);
        if (callers && conditional) break;
      }
    } else checkAttributes(source);
  }
  // Speculative branches routinely backtrack (e.g. a call can start
  // like a declaration). Reuse one private exception within this parse.
  let mismatch;
  const qualified = new Set();
  // Interpolation expressions get fresh tokens and contextual keywords,
  // but share their containing lambda's range variable conflict scope.
  const queryContext = { conflicts:new Set() };
  // Top-level statements can await. Each nested function has its own context,
  // including when its expression body contains an interpolated string.
  let asynchronous = true;
  function withAsync(enabled,read) {
    const previous = asynchronous;
    asynchronous = enabled;
    try { return read(); }
    finally { asynchronous = previous; }
  }
  let fileSymbols;
  const captureSymbols = conditional ? value => { fileSymbols = value; } : undefined;
  function parser(text, initialDepth = 0, position, base = 0, mapping) {
    if (diagnostics || callers) position ??= sourcePositions(text);
    if (callers) mapping ??= lineMap(position);
    const tokens = tokenize(text,symbols,callers,base ? undefined : mapping?.directive,
      initialDepth ? undefined : captureSymbols);
    remaining -= tokens.length - 1;
    if (remaining < 0) throw new SyntaxError('Token limit exceeded');
    // Keep dotted names from real tokens, excluding strings and comments.
    // The language layer has no knowledge of the CLR module list.
    let parameterArrow = false;
    for (let cursor = 0; cursor + 1 < tokens.length; cursor++) {
      if (tokens[cursor].text === ')' && tokens[cursor+1].text === '=>') parameterArrow = true;
      if (tokens[cursor+1].text !== '.' || !identifier(tokens[cursor].text)) continue;
      let name = tokens[cursor].text;
      while (tokens[cursor+1].text === '.' && identifier(tokens[cursor+2].text)) {
        cursor += 2;
        name += '.' + tokens[cursor].text;
      }
      // Only identifier tokens enter this path. Their leading @ distinguishes
      // escaped keywords in the grammar but is never part of the bound name.
      qualified.add(name.includes('@') ? name.replaceAll('@','') : name);
    }
    let i = 0, depth = initialDepth, suffix;
    const peek = (n = 0) => !n && suffix?.index === i ? suffix.text : tokens[i + n]?.text ?? '';
    const take = t => !!t && peek() === t && !!tokens[i++];
    const mark = () => ({i,depth,suffix});
    function reset(point) { ({i,depth,suffix} = point); }
    function fail(reason) {
      mismatch ??= new SyntaxError();
      mismatch.message = reason + ' at offset ' + tokens[i].index;
      throw mismatch;
    }
    function expect(t) {
      if (take(t)) return;
      // In F<T>>=x the first '>' closes a type argument list and the
      // remainder is '>='. Retain the original token for backtracking
      // when a relational expression or a shift assignment wins instead.
      if (t === '>' && (peek() === '>>=' || peek() === '>>>=')) {
        suffix = {index:i,text:peek().slice(1)};
        return;
      }
      fail('Expected ' + t);
    }
    function next() {
      const text = peek();
      if (!text) fail('Unexpected end');
      i++;
      return text;
    }
    function enter() { if (++depth > 128) fail('Nesting limit exceeded'); }
    function leave() { depth--; }
    function identifier(t = peek()) {
      // The lexer already validates each complete token, including Unicode
      // escapes. Its first character distinguishes a name from a literal.
      return /^@?[_\p{L}\p{Nl}]/u.test(t) && !reserved.has(t);
    }
    function id() {
      const token = tokens[i].text;
      if (!identifier(token) || queryKeyword(p)) fail('Expected identifier');
      i++;
      return token[0] === '@' ? token.slice(1) : token;
    }
    function typeArgs() {
      expect('<');
      const names = [];
      do { names.push(type()); } while (take(','));
      expect('>');
      return names;
    }
    function type({nullable = true, array = true, pointer = true, unbound = false} = {}) {
      enter();
      let name = '';
      if (take('delegate')) {
        expect('*');
        name = 'delegate*';
        if (peek() === 'managed' || peek() === 'unmanaged') name += ' ' + next();
        if (take('[')) {
          name += '[' + id();
          while (take(',')) name += ',' + id();
          expect(']');
          name += ']';
        }
        expect('<');
        const parts = [];
        do {
          let modifier = '';
          if (['ref','in','out'].includes(peek())) modifier = next() + ' ';
          if (take('readonly')) modifier += 'readonly ';
          parts.push(modifier + type());
        } while (take(','));
        expect('>');
        name += '<' + parts.join(',') + '>';
      } else if (take('(')) {
        const parts = [];
        do {
          const element = type();
          const label = identifier() ? id() : undefined;
          parts.push(retainTupleNames && label ? element + ' ' + label : element);
        } while (take(','));
        expect(')');
        if (parts.length < 2) fail('Expected tuple type');
        name = '(' + parts.join(',') + ')';
      } else {
        const absolute = peek() === 'global' && peek(1) === '::';
        if (absolute) { next(); next(); }
        do {
          if (name) name += '.';
          name += id();
          if (unbound && peek() === '<' && [',','>'].includes(peek(1))) {
            next();
            name += '<';
            while (take(',')) name += ',';
            expect('>');
            name += '>';
          } else if (peek() === '<') name += '<' + typeArgs().join(',') + '>';
        } while (take('.') || take('::'));
        if (absolute && retainTupleNames) name = 'global::'+name;
      }
      if (nullable && take('?')) name += '?';
      // Array and pointer suffixes can alternate, e.g. int*[]*.
      // Only a new array rank can carry another nullable annotation.
      while (true) {
        if (pointer && take('*')) { name += '*'; continue; }
        if (!array || peek() !== '[' || ![']',','].includes(peek(1))) break;
        next();
        name += '[';
        while (take(',')) name += ',';
        expect(']');
        name += ']';
        if (nullable && take('?')) name += '?';
      }
      leave();
      return name;
    }
    function parseInterpolation(part) {
      const {source,format,span} = part;
      const literalStart = tokens[i - 1].index;
      try {
        const nested = parser(source,depth + 1,position,base + literalStart + span.start,mapping);
        const expr = nested.expression();
        // A trailing literal width was already consumed by the scanner.
        // Generic commas belong to expr, but a second alignment is invalid.
        if (part.alignment !== undefined && nested.take(',')) nested.fail('Duplicate interpolation alignment');
        const alignment = nested.take(',') ? nested.expression() : part.alignment;
        if (nested.peek()) nested.fail('Unexpected token in interpolation');
        return {expr,format,alignment};
      } catch (error) {
        // Rebase once per nesting level. EOF in a trimmed fragment points
        // to the original comma, format colon or closing brace.
        if (error instanceof SyntaxError) {
          error.message = error.message.replace(/ at offset (\d+)$/, (_, position) => {
            const at = Number(position);
            return ' at offset ' + (literalStart + (at === source.length ? span.end : span.start + at));
          });
        }
        throw error;
      }
    }
    function parseExpression(fragment) {
      const nested = parser(fragment,depth + 1);
      const expr = nested.expression();
      if (nested.peek()) nested.fail('Unexpected token');
      return expr;
    }
    // Late binding keeps mutually recursive grammar productions in separate modules.
    const p = {peek,take,expect,fail,enter,leave,id,identifier,type,typeArgs,mark,reset,next,parseExpression,parseInterpolation,
      withAsync,isAsync:()=>asynchronous,queryContext,inQuery:false,parameterArrow,retainTupleNames};
    if (diagnostics) p.location = () => position(base + tokens[i].index);
    if (callers) {
      p.callerLocation = (start=mark())=>mapping.caller(base+tokens[start.i].index);
      p.callerText = (start,end)=>{
        const offset = end.suffix?.index === end.i
          ? tokens[end.i].end - end.suffix.text.length : tokens[end.i-1]?.end;
        if (offset !== undefined) return text.slice(tokens[start.i].index,offset);
      };
    }
    for (const key of ['statement','parameters','methodBody','expression','args','pattern'])
      p[key] = (...args) => p[key](...args);
    for (const build of [expressions, statements, declarations]) Object.assign(p,build(p));
    return p;
  }
  function parseFile(text) {
    try {
      const unit = parser(text).unit(!Array.isArray(source));
      if (conditional) labelConditionalCalls(unit,fileSymbols);
      return unit;
    } catch (error) {
      // Do not expose a speculative branch's stack to callers.
      if (error === mismatch && mismatch) throw new SyntaxError(error.message);
      throw error;
    }
  }
  const unit = Array.isArray(source) ? compilation(source,parseFile,analysis) : parseFile(source);
  if (conditional) unit.hasConditionalCalls = true;
  if (diagnostics || callers) labelLocations(unit.classes);
  return {...unit,qualified};
}
