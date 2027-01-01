import { stringParts } from './lexer.js';
import { query, queryKeyword, withQueryParameters, reservedNames } from './query.js';

const operators = new Map([
  '', '= += -= *= /= %= &= ^= |= <<= >>= >>>= ??=', '?', '??', '||', '&&',
  '|', '^', '&', '== !=', '< > <= >= is as', '<< >> >>>', '+ -', '* / %',
  'switch with', '..',
].flatMap((ops, rank) => ops.split(' ').map(op => [op, rank])));
// nint and nuint are contextual identifiers during syntax disambiguation.
const primitive = /^(?:bool|byte|sbyte|char|short|ushort|int|uint|long|ulong|float|double|decimal|object|string)$/;
const unaryStarts = new Set(['-', '+', '++', '--', '&', '*', '^']);
const operandStarts = new Set(['(', '!', '~', 'this', 'new', 'default', 'true', 'false', 'null',
  'stackalloc', 'typeof', 'sizeof', 'delegate', 'unsafe']);
const literal = value => ({kind:'literal', value});
// After a speculative type argument list, these tokens distinguish a
// method group or generic name from a sequence of relational operators.
const genericFollowers = new Set([
  '', '(', ')', '[', ']', '}', ':', ';', ',', '.', '?.', '?', '==', '!=', '|', '^',
  '&', '&&', '||', '??', '..', '=>', 'is', 'as', 'switch', '<', '<=', '>=',
]);

export function expressions(p) {
  const {peek, take, expect, fail, enter, leave, id, identifier, type, mark, reset, next} = p;

  // Commit ambiguous prefixes only after seeing the distinguishing token.
  function attempt(read) {
    const start = mark();
    try {
      const result = read();
      if (result != null) return result;
    } catch (error) {
      if (!(error instanceof SyntaxError) || /limit exceeded/.test(error.message)) throw error;
    }
    reset(start);
    return null;
  }

  function list(close, read, trailing = false) {
    const items = [];
    if (!take(close)) {
      do {
        items.push(read());
        if (trailing && peek() === ',' && peek(1) === close) next();
      } while (take(','));
      expect(close);
    }
    return items;
  }
  // The compiler reports the bound argument, without names, ref modifiers
  // or transparent wrappers. Preserve the innermost capture through grouping.
  function capture(node, start, end, conditional = false) {
    if (!start || !p.callerText || node.callerText !== undefined) return;
    const text = p.callerText(start, end ?? mark());
    if (text !== undefined) node.callerText = conditional && text.startsWith('?.') ? text.slice(1) : text;
  }
  function callSite(node, start) {
    const location = start && p.callerLocation?.(start);
    if (location) node.callerLocation = location;
    return node;
  }
  // Only a ref-returning invocation can supply storage. Retain the alternate
  // parse across parentheses without exposing it on public nameof literals.
  let nameCalls;
  function storage(node) {
    if (node.kind === 'unary' && (node.op === 'checked' || node.op === 'unchecked')) {
      node.arg = storage(node.arg);
      return node;
    }
    const call = node.nameofCall ?? nameCalls?.get(node);
    if (!call) return node;
    if (node.location) call.location = node.location;
    if (node.callerText !== undefined) call.callerText = node.callerText;
    return call;
  }
  function argument() {
    const argName = identifier() && peek(1) === ':' ? id() : null;
    if (argName) expect(':');
    const modifier = ['ref','out','in'].includes(peek()) ? next() : null;
    const start = p.callerText && mark();
    let arg;
    if (modifier === 'out') arg = attempt(() => ({kind:'out', type:type(), name:id()}));
    arg ??= expression();
    if (modifier) arg = storage(arg);
    capture(arg, start);
    if (modifier) arg.modifier = modifier;
    if (argName) arg.argName = argName;
    return arg;
  }
  function args() {
    expect('(');
    return list(')', argument);
  }
  // Braced initializers are legal in declarations and nested initializers,
  // but cannot stand alone as expressions, including in interpolation holes.
  function initializerValue() {
    if (peek()!=='{') return expression();
    const location = p.location?.();
    enter();
    const result = {kind:'array',items:initializer(),initializer:true};
    leave();
    if (location) result.location = location;
    return result;
  }
  function initializer() {
    expect('{');
    return list('}', () => {
      if (peek() === '[' && afterBracket() === '=') {
        const start = p.callerLocation && mark();
        next();
        const left = callSite({kind:'index', target:null, args:list(']', argument)}, start);
        if (!left.args.length) fail('Expected initializer index');
        expect('=');
        return {kind:'assign', op:'=', left, right:initializerValue()};
      }
      if (identifier() && peek(1)==='=' && peek(2)==='{') {
        const left = {kind:'name',name:id()};
        expect('=');
        return {kind:'assign',op:'=',left,right:initializerValue()};
      }
      return initializerValue();
    }, true);
  }
  function arraySuffix(name, nullableElements, beforeColon) {
    while (true) {
      if (nullableElements && peek() === '?' && peek(1) === '[' && [',',']'].includes(peek(2))) {
        // "value is T?[]" tests the array type. "value is T ? [] : ..."
        // starts a conditional whose first operand is an empty collection.
        if (peek(2) === ']' && beforeColon !== undefined && !enclosingColon(3, beforeColon)) return name;
        name += next();
      }
      if (peek() !== '[' || ![',',']'].includes(peek(1))) return name;
      name += next();
      while (take(',')) name += ',';
      expect(']');
      name += ']';
    }
  }
  function construct() {
    const anonymous = peek() === '{';
    let name = peek() === '(' ? attempt(() => {
      const tuple = type({array:false});
      // A tuple type can itself be the nullable element being constructed.
      // Keep new(x,y) { ... } as target-typed creation with two arguments.
      return peek() === '[' || peek() === '(' || tuple.endsWith('?') && peek() === '{' ? tuple : null;
    }) ?? '' : ['{', '['].includes(peek()) ? '' : type({array:false, pointer:true});
    let sizes;
    while (take('[')) {
      sizes = [];
      let rank = 1;
      if ([',',']'].includes(peek())) {
        while (take(',')) rank++;
        expect(']');
      } else {
        sizes = list(']', () => expression());
        rank = sizes.length;
      }
      name += '[' + ','.repeat(rank - 1) + ']';
      name = arraySuffix(name,false);
      // In "new int[]?[n]" the first rank is part of the nullable
      // element type. The size belongs to the rank after the question
      // mark. A sized rank already completes the creation expression.
      if (sizes.length || peek() !== '?' || peek(1) !== '[') break;
      name += next();
    }
    const hasArgs = peek() === '(';
    const values = hasArgs ? args() : [];
    const init = peek() === '{' ? initializer() : undefined;
    if (!hasArgs && !sizes?.length && !init) fail('Expected constructor arguments or initializer');
    return {kind:'new', name, args:values, init, sizes, anonymous};
  }
  function stackAllocation() {
    const element = peek() === '[' ? '' : type({array:false, pointer:true});
    expect('[');
    const sizes = peek() === ']' ? [] : [expression()];
    expect(']');
    const init = peek() === '{' ? initializer() : undefined;
    if (!init && !sizes.length) fail('Expected stackalloc size or initializer');
    if (!element && sizes.length) fail('Expected stackalloc element type');
    return {kind:'stackalloc', name:element + '[]', sizes, init};
  }
  function skipAttributes() {
    while (take('[')) {
      let level = 1;
      while (level) {
        if (take('[')) level++;
        else if (take(']')) level--;
        else next();
      }
    }
  }
  function scopedParameter() {
    // "scoped" can name a type or an untyped parameter as well as being
    // a modifier on either side of "params".
    return peek() === 'scoped' && (
      ['ref','in','out','params','delegate','('].includes(peek(1)) ||
      (identifier(peek(1)) && ![')',',','='].includes(peek(2)))
    ) && take('scoped');
  }
  function lambdaHead(probeResult = false) {
    // '[' may equally start a collection expression. Parsing its elements
    // during speculation would recursively reparse nested collections.
    const attributeStart = peek()==='[' ? mark() : null;
    if (attributeStart) skipAttributes();
    let isStatic = take('static');
    // In async<T> () => ... the contextual keyword names the return type.
    // It may also be qualified, nullable, an array or a pointer.
    const async = !['=>','<','.','::','?','[','*'].includes(peek(1)) && take('async');
    if (async && !isStatic) isStatic = take('static');
    const anonymous = peek(1) !== '*' && take('delegate');
    const omittedParameters = anonymous && peek() === '{';
    let result, variadic = false;
    const defaults = [], modifiers = [], types = [], scoped = [];
    const readonly = [], parameterAttributes = [];
    if (!anonymous && peek(1) !== '=>') {
      // Explicit return type, including tuple and ref readonly returns.
      result = attempt(() => {
        const byRef = take('ref') ? (take('readonly') ? 'ref readonly ' : 'ref ') : '';
        const name = type({pointer:true});
        return peek() === '(' ? byRef + name : null;
      });
    }
    if (probeResult && !result) return null;
    let params = [];
    if (take('(')) {
      // Avoid recursively parsing defaults during speculation on ordinary
      // parenthesized assignments. A lambda needs a closing parenthesis
      // immediately followed by an arrow.
      if (!anonymous) {
        let level = 1, n = 0;
        while (level && peek(n)) {
          if (peek(n) === '(') level++;
          if (peek(n) === ')') level--;
          n++;
        }
        if (peek(n) !== '=>') return null;
        if (probeResult) return true;
      }
      params = list(')', () => {
        if (variadic) fail('Expected params parameter last');
        parameterAttributes.push(p.attributes());
        const scopedFirst = scopedParameter();
        const modifier = ['ref', 'in', 'out', 'params'].includes(peek()) ? next() : null;
        readonly.push(modifier === 'ref' && take('readonly'));
        scoped.push(scopedFirst || scopedParameter());
        modifiers.push(modifier);
        variadic = modifier === 'params';
        types.push(![',',')','='].includes(peek(1)) ? type({pointer:true}) : null);
        if (reservedNames.has(peek())) fail('Expected parameter name');
        const key = id();
        defaults.push(take('=') ? expression() : null);
        return key;
      });
    } else if (!anonymous) {
      if (reservedNames.has(peek())) return null;
      params = [id()];
    }
    if (!anonymous && !take('=>')) return null;
    const lambda = {kind:'lambda', params, async, static:isStatic, result, defaults, variadic, types, modifiers, scoped};
    if (omittedParameters) lambda.omittedParameters = true;
    if (readonly.includes(true)) lambda.readonly = readonly;
    if (parameterAttributes.some(a=>a.length)) lambda.parameterAttributes = parameterAttributes;
    if (attributeStart) {
      const end = mark();
      reset(attributeStart);
      lambda.attributes = p.attributes();
      reset(end);
    }
    return lambda;
  }
  function anonymousMethod() {
    let n = 0;
    if (peek(n) === 'static') n++;
    if (peek(n) === 'async') n++;
    if (n === 1 && peek(n) === 'static') n++;
    return peek(n) === 'delegate' && peek(n + 1) !== '*';
  }
  function startsOperand() {
    return identifier() || /^(?:[0-9"'@$]|\.\d)/.test(peek()) || operandStarts.has(peek()) || anonymousMethod();
  }
  function genericArguments() {
    expect('<');
    let definite = false;
    const values = [];
    do {
      // A type keyword, function pointer, nullable type or array cannot be
      // either operand of a relational expression. Inspect the token before
      // type() strips @ from identifiers such as @int.
      if (primitive.test(peek()) || peek() === 'delegate') definite = true;
      const name = type();
      if (/[?\]]$/.test(name)) definite = true;
      values.push(name);
    } while (take(','));
    expect('>');
    // In Compare(a < b, c > with), "with" names a value. Only a
    // following initializer makes it the start of a with-expression.
    const withInitializer = peek() === 'with' && peek(1) === '{';
    return definite || genericFollowers.has(peek()) || withInitializer || queryKeyword(p) ? values : null;
  }
  function castType(inPattern = false) {
    const first = peek();
    // A::T<X> is unambiguously a type, but A::T<X>.Value may be a value.
    const alias = peek(1) === '::' && peek(peek(3) === '<' ? afterSpeculation(3, genericArguments) : 3) === ')';
    const name = type();
    expect(')');
    const t = peek();
    if (queryKeyword(p) || (inPattern && ['and','or','when'].includes(t))) return null;
    if (t === '!' && ['.', '?.', ')', ']', '}', ',', ';', ':', '?', '??', '==', '!='].includes(peek(1)))
      return null;
    // A simple name may instead denote a value, as in (rows)[i] or (n)-1.
    const definite = primitive.test(first) || first === 'delegate' || alias || /[?*\]]$/.test(name);
    // Generic names and tuples can be values before binary operators,
    // but C# reads a following collection expression as a cast operand.
    if (startsOperand() ||
        (t === '[' && (definite || /[>)]$/.test(name) || peek(1) === ']')) ||
        (definite && unaryStarts.has(t))) return name;
    return null;
  }
  function parens(beforeColon) {
    const cast = attempt(castType);
    if (cast) return {kind:'cast', name:cast, arg:expression(16,beforeColon)};
    const items = list(')', argument);
    if (!items.length) fail('Expected expression');
    if (items.length !== 1) return {kind:'tuple', items};
    const item = items[0];
    // Grouping ends a conditional access chain while preserving the lvalue.
    if (['member','index','call'].includes(item.kind)) item.parenthesized = true;
    return item;
  }
  function decimalValue(text) {
    const [mantissa, exponent = '0'] = text.split(/[eE]/);
    const point = mantissa.indexOf('.');
    const fraction = point < 0 ? 0 : mantissa.length - point - 1;
    const digits = mantissa.replace('.', '').replace(/^0+/, '');
    if (!digits) return 0;
    const scale = fraction - Number(exponent);
    const whole = digits.length - scale;
    if (whole > 29) fail('Decimal literal out of range');
    if (whole < -28) return 0;

    // Decimal has a 96-bit coefficient and at most 28 fractional digits.
    // Round directly from the source at each candidate scale: rounding a
    // previous result again can change a midpoint. Never expand an exponent
    // into an unbounded BigInt or allocate more than 29 coefficient digits.
    const places = Math.min(28, Math.max(scale, 0), 29 - whole);
    for (let n = places; n >= 0; n--) {
      const keep = whole + n;
      let coefficient = BigInt(digits.slice(0, keep).padEnd(keep, '0') || '0');
      const next = digits[keep];
      if (next > '5' || (next === '5' && (coefficient % 2n || /[1-9]/.test(digits.slice(keep + 1)))))
        coefficient++;
      if (coefficient <= 0xffff_ffff_ffff_ffff_ffff_ffffn)
        return Number(coefficient + 'e-' + n);
    }
    fail('Decimal literal out of range');
  }

  function number(text) {
    const spelling = text.replaceAll('_','');
    if (/[mM]$/.test(spelling)) {
      const decimalText = spelling.slice(0, -1);
      return {...literal(decimalValue(decimalText)), numericType:'decimal', decimalText};
    }
    const raw = spelling.toLowerCase();
    const prefix = /^0[xb]/.exec(raw)?.[0] ?? '';
    if (!prefix && /[.efd]/.test(raw)) {
      const numericType = raw.endsWith('f') ? 'float' : 'double';
      const parsed = Number(raw.replace(/[fd]$/, ''));
      const value = numericType==='float' ? Math.fround(parsed) : parsed;
      if (!Number.isFinite(value)) fail('Numeric literal out of range');
      return {...literal(value), numericType};
    }

    // Bound the conversion before constructing a BigInt, even for an
    // unusually long token. Leading zeroes never affect the inferred type.
    const suffix = /[ul]+$/.exec(raw)?.[0] ?? '';
    const digits = raw.slice(prefix.length, raw.length - suffix.length).replace(/^0+/, '') || '0';
    const maxDigits = prefix === '0x' ? 16 : prefix === '0b' ? 64 : 20;
    if (digits.length > maxDigits) fail('Integer literal out of range');
    const exact = BigInt(prefix + digits);
    if (exact > 0xffff_ffff_ffff_ffffn) fail('Integer literal out of range');
    const result = literal(exact <= Number.MAX_SAFE_INTEGER ? Number(exact) : exact);
    if (suffix === 'u') result.numericType = exact <= 0xffff_ffffn ? 'uint' : 'ulong';
    else if (suffix.length === 2 || exact > 0x7fff_ffff_ffff_ffffn) result.numericType = 'ulong';
    else if (suffix === 'l' || exact > 0xffff_ffffn) result.numericType = 'long';
    else if (exact > 0x7fff_ffffn) result.numericType = 'uint';
    return result;
  }

  function negate(beforeColon) {
    const start = mark().i, token = peek();
    const arg = expression(16,beforeColon);
    // C# gives the two signed minima a special type only when the immediate
    // operand is the literal itself. Parentheses and postfix operators matter.
    if (mark().i === start + 1 && arg.kind === 'literal' && !/[uU]/.test(token)) {
      if (arg.numericType === 'uint' && arg.value === 0x8000_0000)
        return {...literal(-0x8000_0000), numericType:'int'};
      if (arg.numericType === 'ulong' && arg.value === 0x8000_0000_0000_0000n)
        return {...literal(-0x8000_0000_0000_0000n), numericType:'long'};
    }
    return {kind:'unary', op:'-', arg};
  }

  function primary(min, beforeColon) {
    const t = peek();
    if (t === 'from') {
      const result = query(p,beforeColon);
      if (result) return result;
    }
    // Explicit lambda return types require a parameter list. Avoid parsing
    // every dotted name as a possible type in files without a “) =>” pair.
    const modifier = t === 'async' || t === 'static' || t === 'delegate';
    if (modifier && anonymousMethod() || min === 1 && (modifier || t === '[' ||
        peek(1) === '=>' || p.parameterArrow && (t === '(' || t === 'ref' ||
          identifier() && ['(', '<', '[', '.', '?', '::', '*'].includes(peek(1))))) {
      const start = mark();
      const head = attempt(lambdaHead);
      if (head) {
        head.body = withQueryParameters(p,head.params,() =>
          p.withAsync(head.async,()=>peek() === '{' ? p.statement() : {kind:'return', expr:expression()}));
        if (head.async) head.body.async = true;
        // "ok ? () => value : null" initially looks like a lambda returning
        // "ok?". Only the colon after its body resolves the ambiguity. Reuse
        // the parsed lambda so nested conditionals do not reparse their bodies.
        if (head.result?.endsWith('?') && peek() === ':' && !head.static && !head.async &&
            !enclosingColon(0,beforeColon)) {
          const end = mark();
          reset(start);
          const test = expression(3);
          expect('?');
          head.result = null;
          reset(end);
          expect(':');
          return {kind:'conditional',test,yes:head,no:expression(1,beforeColon)};
        }
        return head;
      }
    }
    if (take('new')) return construct();
    if (take('stackalloc')) return stackAllocation();
    if (take('true') || take('false') || take('null')) return literal(t === 'null' ? null : t === 'true');
    if (/^(?:\d|\.\d)/.test(t)) {
      const result = number(t);
      next();
      return result;
    }
    if (/^(?:[$@]*"|')/.test(t)) {
      const parts = stringParts(next());
      if (t.startsWith("'")) return {...literal(parts[0]), numericType:'char'};
      const utf8 = /[uU]8$/.test(t);
      // Even an interpolation without holes may construct a custom handler.
      if (!utf8 && !/^@?\$/.test(t) && parts.length === 1 && typeof parts[0] === 'string') return literal(parts[0]);
      return {kind:'interpolate', utf8, parts:parts.map(part => typeof part === 'string' ? part :
        p.parseInterpolation(part))};
    }
    if (take('(')) return parens(beforeColon);
    if (take('[')) {
      const result = {kind:'array', items:[]};
      if (peek() === 'with' && peek(1) === '(') {
        next();
        result.constructorArgs = args();
        if (take(']')) return result;
        expect(',');
      }
      result.items = list(']', () => {
        if (peek() === 'with' && peek(1) === '(') fail('Collection arguments must come first');
        return take('..') ? {kind:'unary', op:'..', arg:expression()} : expression();
      }, true);
      return result;
    }
    if (take('throw')) return {kind:'throw', expr:expression(3,beforeColon)};
    if (take('default') || take('typeof') || take('sizeof')) {
      if (t === 'default' && peek() !== '(') return {kind:t, name:''};
      expect('(');
      const name = type({pointer:true, unbound:t === 'typeof'});
      expect(')');
      return {kind:t, name};
    }
    if (t === 'nameof' && peek(1) === '(') {
      const start = p.callerLocation && mark();
      next();
      expect('(');
      const operand = mark();
      const unbound = attempt(() => {
        const name = type({unbound:true});
        if (!take(')')) return null;
        let depth = 0, start = 0, end = name.length;
        for (let i = 0; i < name.length; i++) {
          if (name[i] === '<' && depth++ === 0) end = i;
          if (name[i] === '>') depth--;
          if (!depth && name[i] === '.') { start = i + 1; end = name.length; }
        }
        return name.slice(start,end);
      });
      // The public AST and attribute readers use the compile-time name.
      // Runtime binding can instead find a callable named nameof. Preserve
      // the argument syntax when it is also a valid invocation operand.
      const end = unbound && mark();
      if (unbound) reset(operand);
      const values = unbound ? attempt(() => list(')',argument)) : list(')',argument);
      if (!values) {
        reset(end);
        return literal(unbound);
      }
      const call = callSite({kind:'call',callee:{kind:'name',name:t},args:values},start);
      const name = unbound || values[0]?.name;
      if (values.length !== 1 || !name || values[0].argName || values[0].modifier) return call;
      const result = literal(name);
      if (p.retainTupleNames) result.nameofCall = call;
      else (nameCalls ??= new WeakMap()).set(result,call);
      return result;
    }
    if (take('unsafe') || take('checked') || take('unchecked')) {
      expect('(');
      const start = p.callerText && mark();
      const arg = expression();
      const result = {kind:'unary', op:t, arg};
      if (arg.callerText !== undefined) result.callerText = arg.callerText;
      else capture(result,start);
      expect(')');
      return result;
    }
    if (t === 'await' && !p.isAsync())
      return {kind:'name',name:id()};
    // A ref expression includes the entire assignment or conditional that
    // selects a storage location, unlike a high-precedence unary operator.
    if (take('ref')) return {kind:'unary', op:'ref', arg:storage(expression(1,beforeColon))};
    if (take('-')) return negate(beforeColon);
    if (['++','--','&'].includes(t))
      return {kind:'unary', op:next(), arg:storage(expression(16,beforeColon))};
    if (['!', '~', '+', '^', 'await', '*'].includes(t))
      return {kind:'unary', op:next(), arg:expression(16,beforeColon)};
    if (t === '..') return range(null,beforeColon);
    if (identifier() && peek(1) === '::') {
      const alias = id();
      expect('::');
      const name = id();
      // Only the unescaped qualifier bypasses lexical names and aliases.
      // Keep that fact on the root even when generic/member suffixes follow.
      return t === 'global' ? {kind:'name',name,global:true} :
        {kind:'member',target:{kind:'name',name:alias,aliasRoot:true},name,alias:true};
    }
    if (take('this') || take('base')) return {kind:'name',name:t,receiver:true};
    return {kind:'name',name:id()};
  }

  function range(left,beforeColon) {
    expect('..');
    const hasRight = !queryKeyword(p) && (startsOperand() || unaryStarts.has(peek()) || peek() === '[');
    const right = hasRight ? expression(16,beforeColon) : null;
    return {kind:'range', left, right};
  }
  function switchArm() {
    const test = pattern();
    const guard = take('when') ? expression(2) : null;
    expect('=>');
    return {pattern:test, guard, expr:expression()};
  }

  function afterBracket(start = 0) {
    return peek(bracketEnd(start));
  }
  function bracketEnd(start) {
    let level = 1, n = start + 1;
    while (level && peek(n)) {
      if (peek(n) === '[') level++;
      if (peek(n) === ']') level--;
      n++;
    }
    return n;
  }

  function optionalIndex(colons) {
    if (peek() !== '?' || peek(1) !== '[') return false;
    // A collection in the true branch may have a suffix such as [1][0],
    // [1] switch { ... } or [] ?? fallback before the matching colon.
    const end = bracketEnd(1);
    if (!enclosingColon(end,colons)) return false;
    // In "ok ? [A] int? (int x) => x : null" the second '?' belongs
    // to the lambda result. Check only its header, without evaluating
    // attribute arguments or parsing default values speculatively.
    const token = peek(end);
    if (identifier(token) || ['static','ref','delegate','(','['].includes(token))
      return afterSpeculation(1,()=>lambdaHead(true))===1;
    return true;
  }

  function afterSpeculation(n, read) {
    const start = mark();
    reset({...start, i:start.i + n});
    const result = attempt(read);
    const end = mark().i - start.i;
    reset(start);
    return result ? end : n;
  }

  function enclosingColon(n,colons) {
    // a ? b?[0] : c  vs.  a ? b ? [0] : [1] : [2]
    // The true branch may itself start another collection conditional.
    let nesting = 0;
    for (; peek(n); n++) {
      const token = peek(n);
      if (['(','[','{'].includes(token)) nesting++;
      else if ([')',']','}'].includes(token)) {
        if (!nesting) break;
        nesting--;
      } else if (!nesting) {
        if (token === ',' || token === ';') break;
        if (queryKeyword(p,n)) return colons >= (p.queryContext.outerColons ?? 0);
        // A generic invocation can contain commas, and the type following
        // "as" can contain nullable suffixes. Neither delimits a branch.
        if (token === '<' && identifier(peek(n - 1))) {
          const end = afterSpeculation(n, genericArguments);
          if (end > n) n = end - 1;
        }
        if (token === 'as') n = afterSpeculation(n + 1, asType) - 1;
        // A nullable element annotation can also occur after a pattern
        // combinator. Counting it as a conditional would turn an earlier
        // collection arm into an indexer in a nested conditional.
        if (token === 'is' || token === 'not' || token === 'and' || token === 'or') {
          const end = afterSpeculation(n+1,()=>type({pointer:false}));
          if (end > n+1 && peek(end-1) === ']' &&
              (identifier(peek(end)) || peek(end) === '{')) n = end-1;
        }
        // A nullable constructor or spaced conditional access in a later
        // branch has no matching colon of its own.
        if (token === 'new') n = afterSpeculation(n + 1,type) - 1;
        // A rank specifier such as ?[,] cannot start a collection arm,
        // even in a type pattern without a following designation.
        if (token === '?' && peek(n + 1) !== '.' &&
            !(peek(n+1) === '[' && peek(n+2) === ',')) colons++;
        if (token === ':' && --colons < 0) return false;
      }
    }
    return true;
  }

  function asType() {
    const name = type();
    // A '?' followed by an expression starts the conditional operator.
    // Rewind only this suffix so "T?[] ? -a : b" retains nullable elements.
    const suffix = /\?\**$/.exec(name)?.[0];
    if (suffix && !queryKeyword(p) && (suffix.length > 1 || startsOperand() || unaryStarts.has(peek()) ||
        ['throw','static','ref','..'].includes(peek()))) {
      const end = mark();
      reset({...end, i:end.i - suffix.length});
      return name.slice(0,-suffix.length);
    }
    return name;
  }

  function expression(min = 1, beforeColon = 0) {
    const location = p.location?.();
    enter();
    const start = (p.callerLocation || p.callerText) && mark();
    const head = primary(min,beforeColon);
    if (start && !head.callerLocation && (head.kind === 'new' || head.kind === 'call' || head.constructorArgs))
      callSite(head,start);
    const result = expressionTail(head,min,beforeColon,start);
    leave();
    if (location) result.location ??= location;
    return result;
  }

  function expressionTail(left, min, beforeColon, start) {
    let method = start, receiverEnd, receiverStart = start, conditionalStart;
    for (let chain = 0; ; chain++) {
      if (chain > 256) fail('Expression length limit exceeded');
      const spaced = peek() === '?' && peek(1) === '.';
      if (spaced || peek() === '.' || peek() === '?.' || peek() === '->') {
        if (start) {
          receiverEnd = mark();
          receiverStart = conditionalStart ?? start;
        }
        const op = next();
        if (start && (spaced || op === '?.')) conditionalStart = spaced ? mark() : receiverEnd;
        if (spaced) next();
        if (start) method = mark();
        left = {kind:op === '->' ? 'pointer' : 'member', target:left, name:id(), optional:spaced || op === '?.'};
        continue;
      }
      if (peek() === '<' && !left.typeArgs && ['name','member','pointer'].includes(left.kind) &&
          (identifier(peek(1)) || peek(1) === '(' || peek(1) === 'delegate')) {
        const types = attempt(genericArguments);
        if (types) { left.typeArgs = types; continue; }
      }
      if (peek() === '(') {
        if (receiverEnd && left.kind === 'member')
          capture(left.target,receiverStart,receiverEnd,receiverStart !== start);
        left = callSite({kind:'call', callee:left, args:args(), types:left.typeArgs}, method);
        continue;
      }
      const optional = optionalIndex(beforeColon);
      if (start && (optional || peek() === '['))
        capture(left,conditionalStart ?? start,undefined,!!conditionalStart);
      if (optional) next();
      if (peek() === '[') {
        const bracket = start && mark();
        if (optional) conditionalStart = bracket;
        next();
        const indices = list(']', argument);
        if (!indices.length) fail('Expected index');
        left = callSite({kind:'index', target:left, args:indices, optional}, bracket);
        continue;
      }
      if (peek() === '!') {
        capture(left,start);
        next();
        continue;
      }
      if (peek() === '++' || peek() === '--') {
        left = {kind:'unary', op:next(), arg:storage(left), postfix:true};
        continue;
      }
      let op = peek();
      if ((op === '>' || op === '<') && peek(1) === op)
        op = op === '>' && peek(2) === '>' ? '>>>' : op + op;
      const rank = operators.get(op);
      if (!rank || rank < min) break;
      if (op === '..') { left = range(left,beforeColon); continue; }
      next();
      if (rank === 11) for (let n = 1; n < op.length; n++) next();
      if (op === '?') {
        const yes = expression(1, beforeColon + 1);
        expect(':');
        left = {kind:'conditional', test:left, yes, no:expression(1, beforeColon)};
      } else if (op === 'as') {
        left = {kind:'cast', arg:left, name:asType(), soft:true};
      } else if (op === 'is') {
        left = {kind:'is', arg:left, pattern:pattern(1, true, beforeColon)};
      } else if (op === 'switch') {
        expect('{');
        left = {kind:'switch', arg:left, arms:list('}', switchArm, true)};
      } else if (op === 'with') {
        left = {kind:'with', arg:left, init:initializer()};
      } else {
        if (rank === 1) left = storage(left);
        if (rank === 1 && !['name','member','index','tuple','pointer','call'].includes(left.kind) &&
            !(left.kind === 'conditional' && left.yes.op === 'ref' && left.no.op === 'ref') &&
            !(left.kind === 'unary' && left.op === '*')) fail('Invalid assignment target');
        const right = expression(rank === 1 || op === '??' ? rank : rank + 1, beforeColon);
        left = {kind:rank === 1 ? 'assign' : 'binary', op, left, right};
      }
    }
    return left;
  }

  function startsPatternContinuation(offset) {
    return ['and','or','when'].includes(peek(offset)) &&
      ![')',']','}',',',':','=>','&&','||','?',';','==','!='].includes(peek(offset+1));
  }
  function binding() {
    if (!identifier() || queryKeyword(p) || startsPatternContinuation(0)) return;
    return id();
  }
  function listPattern() {
    let sliced = false;
    const items = list(']', () => {
      if (!take('..')) return pattern();
      if (sliced) fail('Only one slice is allowed in a list pattern');
      sliced = true;
      if (peek() === ']' || peek() === ',') return {kind:'slice'};
      const sub = pattern();
      return sub.kind === 'var' ? {kind:'slice', binding:sub.binding} : {kind:'slice', pattern:sub};
    }, true);
    return {kind:'list', items, binding:binding()};
  }
  function continuesConstant(min) {
    const op = peek();
    if (op === 'with' && peek(1) !== '{') return false;
    return operators.get(op) >= min || (op === '<' || op === '>') && peek(1) === op;
  }
  function simplePattern(isTest, beforeColon, constantMin) {
    if (take('_')) return {kind:'discard'};
    if (['nameof','checked','unchecked'].includes(peek()) && peek(1) === '(')
      return {kind:'constant',expr:expression(constantMin)};
    if (peek() === '(') {
      // Parentheses can also enclose a cast in a constant pattern, or
      // introduce the element type of an array of tuples.
      const start = mark();
      next();
      const cast = attempt(() => castType(true));
      reset(start);
      if (cast) return {kind:'constant',expr:expression(constantMin)};
      const tuple = attempt(() => {
        const name = arraySuffix(type({nullable:false}),true,beforeColon);
        return name.endsWith(']') ? name : null;
      });
      if (tuple) return peek()==='{' ? propertyPattern(tuple) : {kind:'type',name:tuple,binding:binding()};
    }
    if (take('not')) return {kind:'not', pattern:pattern(3, isTest, beforeColon, constantMin)};
    if (peek() === 'var' && (identifier(peek(1)) || peek(1) === '(')) {
      // A constant named var can precede a guard or a pattern combinator.
      // Escaped designations such as var @when still introduce variables.
      if (startsPatternContinuation(1)) return {kind:'constant',expr:{kind:'name',name:id()}};
      next();
      return designation();
    }
    if (['<', '>', '<=', '>='].includes(peek())) return {kind:'relational', op:next(), expr:expression(11)};
    if (take('[')) return listPattern();
    const prefix = mark();
    // Multiplication can follow a constant name. A pointer is not a pattern
    // type, so do not consume its '*' while speculating here.
    const name = identifier() ? attempt(() => arraySuffix(type({nullable:false,pointer:false}),true,beforeColon)) : null;
    if (peek()==='{') return propertyPattern(name);
    if (take('(')) {
      const items = list(')', () => {
        const label = identifier() && peek(1) === ':' ? id() : null;
        if (label) expect(':');
        const item = pattern(1, isTest, undefined, 2);
        if (label) item.label = label;
        return item;
      });
      // A single subpattern is normally grouping. A positional label,
      // trailing designation or property clause selects deconstruction.
      if (!name && items.length === 1 && !items[0].label && peek() !== '{') {
        const capture = binding();
        if (capture) return {kind:'positional', name, items, binding:capture};
        const item = items[0];
        // A grouped constant may be only the left operand, e.g. (A+1)*2.
        // Continue from its parsed tree to avoid reparsing nested groups.
        if (continuesConstant(constantMin)) {
          if (item.kind === 'constant')
            return {kind:'constant',expr:expressionTail(item.expr,constantMin,0)};
          if (item.kind === 'type' && !item.binding) {
            reset(prefix);
            return {kind:'constant',expr:expression(constantMin)};
          }
        }
        return item;
      }
      if (peek() === '{')
        return {kind:'and', left:{kind:'positional', name, items}, right:pattern(3, isTest)};
      return {kind:'positional', name, items, binding:binding()};
    }
    if (name && !continuesConstant(constantMin)) {
      const key = binding();
      if (key || isTest || primitive.test(name) || name === 'nint' || name === 'nuint' ||
          name.endsWith(']') || name.endsWith('>'))
        return {kind:'type', name, binding:key};
    }
    reset(prefix);
    return {kind:'constant', expr:expression(constantMin)};
  }
  function propertyPattern(name) {
    expect('{');
    const properties = list('}', () => {
      let key = id();
      while (take('.')) key += '.' + id();
      expect(':');
      return {key, pattern:pattern()};
    }, true);
    return {kind:'property', name, properties, binding:binding()};
  }
  function designation() {
    if (take('_')) return {kind:'discard'};
    if (!take('(')) return {kind:'var',binding:id()};
    enter();
    const items = list(')',designation);
    if (items.length < 2) fail('Expected deconstruction pattern');
    leave();
    return {kind:'positional',items};
  }
  // An ungrouped 'is' operand ends before equality and bitwise operators.
  // Switch arms, grouped patterns and subpatterns admit them in constants.
  function pattern(min = 1, isTest = false, beforeColon, constantMin = isTest ? 11 : 2) {
    enter();
    let left = simplePattern(isTest, beforeColon, constantMin);
    for (let chain = 0; ; chain++) {
      if (chain > 256) fail('Pattern length limit exceeded');
      const rank = peek() === 'and' ? 2 : peek() === 'or' ? 1 : 0;
      if (rank < min) break;
      left = {kind:next(), left, right:pattern(rank + 1, isTest, beforeColon, constantMin)};
    }
    leave();
    return left;
  }
  return {expression, args, pattern, initializer, initializerValue};
}
