import { Thrown } from '../runtime/errors.js';

// Compile a limited pattern into a Thompson NFA. Each state is visited at most
// once per input position, even for nested repetitions or ambiguous alternatives.
function compile(pattern, tick) {
  if (pattern.length > 1024) throw new RangeError('Regex pattern limit');
  let i = 0, states = 0;
  function take(c) {
    if (pattern[i] !== c) return false;
    i++;
    return true;
  }
  function invalid() {
    throw new Thrown({ Name: 'ArgumentException', Message: 'Invalid or unsupported regex at ' + i });
  }
  function state(node) {
    tick();
    if (++states > 4096) throw new RangeError('Regex state limit');
    return node;
  }
  function character() {
    const c = pattern[i++];
    if (c === undefined) invalid();
    if (c !== '\\') return c;
    const escape = pattern[i++];
    if (!escape) invalid();
    if (escape === 'n') return '\n';
    if (escape === 'r') return '\r';
    if (escape === 't') return '\t';
    if (escape === 'd') return ch => /\p{Nd}/u.test(ch);
    if (escape === 's') return ch => /\s/.test(ch);
    if (escape === 'w') return ch => /[\p{L}\p{Mn}\p{Nd}\p{Pc}]/u.test(ch);
    if (/[a-zA-Z0-9]/.test(escape)) invalid();
    return escape;
  }
  function characterClass() {
    const negate = take('^'), tests = [];
    while (!take(']')) {
      const first = character();
      if (pattern[i] === '-' && pattern[i+1] !== ']') {
        i++;
        const last = character();
        if (typeof first !== 'string' || typeof last !== 'string' || first > last) invalid();
        tests.push(ch => first <= ch && ch <= last);
      } else tests.push(typeof first === 'string' ? ch => ch === first : first);
    }
    if (!tests.length) invalid();
    return ch => negate !== tests.some(test => { tick(); return test(ch); });
  }
  function atom(depth) {
    if (take('(')) {
      if (take('?') && !take(':')) invalid();
      const group = alternatives(depth + 1);
      if (!take(')')) invalid();
      return group;
    }
    if (take('^')) return next => state({ anchor: 'start', next });
    if (take('$')) return next => state({ anchor: 'end', next });
    if ('*+?{}]'.includes(pattern[i])) invalid();
    const item = take('[') ? characterClass() : take('.') ? ch => ch !== '\n' : character();
    const test = typeof item === 'string' ? ch => ch === item : item;
    return next => state({ test, next });
  }
  function count() {
    const start = i;
    while (i < pattern.length && /[0-9]/.test(pattern[i])) i++;
    const value = Number(pattern.slice(start, i));
    if (i === start || value > 128) invalid();
    return value;
  }
  function quantify(build) {
    let min, max;
    if (take('?')) [min,max] = [0,1];
    else if (take('*')) [min,max] = [0,Infinity];
    else if (take('+')) [min,max] = [1,Infinity];
    else if (take('{')) {
      min = count();
      max = take(',') ? (pattern[i] === '}' ? Infinity : count()) : min;
      if (!take('}') || min > max) invalid();
    } else return build;
    return next => {
      tick();
      if (max === Infinity) {
        const loop = state({ edges:[next] });
        loop.edges.push(build(loop));
        next = loop;
      } else {
        for (let n = min; n < max; n++) next = state({ edges:[next,build(next)] });
      }
      for (let n = 0; n < min; n++) next = build(next);
      return next;
    };
  }
  function alternatives(depth) {
    if (depth > 32) throw new RangeError('Regex nesting limit');
    const branches = [];
    do {
      const terms = [];
      while (i < pattern.length && pattern[i] !== ')' && pattern[i] !== '|') {
        tick();
        terms.push(quantify(atom(depth)));
      }
      if (!terms.length) invalid();
      branches.push(next => terms.reduceRight((tail, build) => build(tail), next));
    } while (take('|'));
    return branches.length === 1 ? branches[0] : next => state({ edges: branches.map(build => build(next)) });
  }
  const start = alternatives(0)({ accept: true });
  if (i !== pattern.length) invalid();
  return start;
}

export function regex({ tick }) {
  function IsMatch(input, pattern, ...options) {
    if (typeof input !== 'string' || typeof pattern !== 'string' || options.length)
      throw new TypeError('Expected Regex.IsMatch(string, string)');
    if (!pattern) return true;
    const start = compile(pattern, tick);
    let active = new Set();
    for (let i = 0; i <= input.length; i++) {
      const next = new Set();
      active.add(start);
      // Set iteration includes newly discovered zero-width transitions.
      for (const node of active) {
        tick();
        if (node.accept) return true;
        if (node.edges) for (const edge of node.edges) active.add(edge);
        else if (node.anchor === 'start') {
          if (i === 0) active.add(node.next);
        } else if (node.anchor === 'end') {
          if (i === input.length || (i === input.length - 1 && input[i] === '\n')) active.add(node.next);
        } else if (i < input.length && node.test(input[i])) next.add(node.next);
      }
      active = next;
    }
    return false;
  }
  return { globals: { Regex: Object.freeze({ IsMatch }) } };
}
