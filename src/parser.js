import { tokenize } from './language/lexer.js';
import { expressions } from './language/expressions.js';
import { statements } from './language/statements.js';
import { declarations } from './language/declarations.js';
import { queryKeyword } from './language/query.js';
import { compilation } from './language/compilation.js';

const reserved = new Set(('return if else while for foreach do break continue goto switch case try catch finally throw lock unsafe using namespace class struct interface delegate new true false null as is out ref in default typeof sizeof stackalloc public private protected internal static abstract sealed override const enum operator params readonly this').split(' '));

export function parse(source, symbols, retainTupleNames = false) {
  let remaining = 100000;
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
  function parser(text, initialDepth = 0) {
    const tokens = tokenize(text,symbols);
    remaining -= tokens.length - 1;
    if (remaining < 0) throw new SyntaxError('Token limit exceeded');
    // Keep dotted names from real tokens, excluding strings and comments.
    // The language layer has no knowledge of the CLR module list.
    for (let cursor = 0; cursor < tokens.length; cursor++) {
      if (tokens[cursor+1]?.text !== '.' || !identifier(tokens[cursor].text)) continue;
      const parts = [tokens[cursor].text];
      while (tokens[cursor+1]?.text === '.' && identifier(tokens[cursor+2].text)) {
        cursor += 2;
        parts.push(tokens[cursor].text);
      }
      qualified.add(parts.join('.'));
    }
    let i = 0, depth = initialDepth;
    const peek = (n = 0) => tokens[i + n]?.text ?? '';
    const take = t => !!t && peek() === t && !!tokens[i++];
    const mark = () => ({i,depth});
    function reset(point) { ({i,depth} = point); }
    function fail(reason) { throw new SyntaxError(reason + ' at offset ' + tokens[i].index); }
    function expect(t) { if (!take(t)) fail('Expected ' + t); }
    function next() { if (!peek()) fail('Unexpected end'); return tokens[i++].text; }
    function enter() { if (++depth > 128) fail('Nesting limit exceeded'); }
    function leave() { depth--; }
    function identifier(t = peek()) {
      return /^@?[_\p{L}\p{Nl}][\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}\p{Cf}]*$/u.test(t) && !reserved.has(t);
    }
    function id() {
      if (!identifier() || queryKeyword(p)) fail('Expected identifier');
      return next().replace(/^@/,'');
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
        if (peek() === 'global' && peek(1) === '::') { next(); next(); }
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
      }
      if (nullable && take('?')) name += '?';
      while (pointer && take('*')) name += '*';
      while (array && peek() === '[' && [']',','].includes(peek(1))) {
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
        const nested = parser(source,depth + 1);
        const expr = nested.expression();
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
      withAsync,isAsync:()=>asynchronous,queryContext,inQuery:false};
    for (const key of ['statement','parameters','methodBody','expression','args','pattern'])
      p[key] = (...args) => p[key](...args);
    for (const build of [expressions, statements, declarations]) Object.assign(p,build(p));
    return p;
  }
  const unit = Array.isArray(source)
    ? compilation(source,text=>parser(text).unit())
    : parser(source).unit();
  return {...unit,qualified};
}
