import { Thrown } from '../runtime/errors.js';

const RegexOptions = Object.freeze({ None:0, IgnoreCase:1, Compiled:8 });
const word = ch => ch !== undefined && /[\p{L}\p{Mn}\p{Nd}\p{Pc}]/u.test(ch);

// Compile a limited pattern into a Thompson NFA. Each state is visited at most
// once per input position, even for nested repetitions or ambiguous alternatives.
function compile(pattern, tick, options) {
  if (pattern.length > 1024) throw new RangeError('Regex pattern limit');
  let i = 0, states = 0, groups = 0, ignoreCase = Boolean(options & RegexOptions.IgnoreCase);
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
    if (escape === 'w') return word;
    if (escape === 'W') return ch => !word(ch);
    if (escape === 'S') return ch => !/\s/.test(ch);
    if (escape === 'D') return ch => !/\p{Nd}/u.test(ch);
    if (/[a-zA-Z0-9]/.test(escape)) invalid();
    return escape;
  }
  function literal(c) {
    return ignoreCase ? ch => ch.toLowerCase() === c.toLowerCase() : ch => ch === c;
  }
  function characterClass() {
    const negate = take('^'), tests = [];
    while (!take(']')) {
      const first = character();
      if (pattern[i] === '-' && pattern[i+1] !== ']') {
        i++;
        const last = character();
        if (typeof first !== 'string' || typeof last !== 'string' || first > last) invalid();
        const range = ch => first <= ch && ch <= last;
        tests.push(ignoreCase ? ch => range(ch) || range(ch.toLowerCase()) || range(ch.toUpperCase()) : range);
      } else tests.push(typeof first === 'string' ? literal(first) : first);
    }
    if (!tests.length) invalid();
    return ch => negate !== tests.some(test => { tick(); return test(ch); });
  }
  function atom(depth) {
    if (take('(')) {
      const outer = ignoreCase;
      let index;
      if (take('?')) {
        if (take('i')) {
          ignoreCase = true;
          if (take(')')) return next => next;
        }
        if (!take(':')) invalid();
      } else {
        if (++groups > 64) throw new RangeError('Regex group limit');
        index = 2 * groups;
      }
      const group = alternatives(depth + 1);
      if (!take(')')) invalid();
      ignoreCase = outer;
      if (!index) return group;
      return next => state({ save:index, next:group(state({ save:index+1, next })) });
    }
    if (pattern.startsWith('\\b', i) || pattern.startsWith('\\B', i)) {
      const boundary = pattern[i+1] === 'b';
      i += 2;
      return next => state({ boundary, next });
    }
    if (take('^')) return next => state({ anchor: 'start', next });
    if (take('$')) return next => state({ anchor: 'end', next });
    if ('*+?{}]'.includes(pattern[i])) invalid();
    const item = take('[') ? characterClass() : take('.') ? ch => ch !== '\n' : character();
    const test = typeof item === 'string' ? literal(item) : item;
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
    const lazy = take('?');
    const choices = (repeat, done) => lazy ? [done,repeat] : [repeat,done];
    return next => {
      tick();
      if (max === Infinity) {
        const loop = state({});
        loop.edges = choices(build(loop),next);
        next = loop;
      } else {
        for (let n = min; n < max; n++) next = state({ edges:choices(build(next),next) });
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
  const start = pattern ? alternatives(0)({ accept: true }) : { accept:true };
  if (i !== pattern.length) invalid();
  return {start,groups};
}

// Priority is leftmost first. On acceptance discard lower-priority paths,
// but keep any higher-priority paths that consumed this character. This lets
// greedy captures grow without backtracking on previously visited input.
function search({ start }, input, offset, check, capture) {
  let active = [], best;
  for (let i = offset; i <= input.length; i++) {
    const seen = new Set(), next = [];
    active.reverse();
    if (!best) active.unshift({ node:start, slots:[i] });
    while (active.length) {
      const { node, slots } = active.pop();
      if (seen.has(node)) continue;
      seen.add(node);
      check();
      if (node.accept) {
        if (!capture) return true;
        best = slots.slice();
        best[1] = i;
        break;
      }
      if (node.edges) {
        for (let j = node.edges.length - 1; j >= 0; j--) active.push({ node:node.edges[j], slots });
      } else if (node.save !== undefined) {
        const saved = capture ? slots.slice() : slots;
        if (capture) saved[node.save] = i;
        active.push({ node:node.next, slots:saved });
      } else if (node.test) {
        if (i < input.length && node.test(input[i])) next.push({ node:node.next, slots });
      } else {
        const pass = node.anchor === 'start' ? i === 0 :
          node.anchor === 'end' ? i === input.length || (i === input.length-1 && input[i] === '\n') :
            node.boundary === (word(input[i-1]) !== word(input[i]));
        if (pass) active.push({ node:node.next, slots });
      }
    }
    if (best && !next.length) break;
    active = next;
  }
  return best;
}

function result(input, slots, count) {
  const Groups = [];
  for (let i = 0; i <= (slots ? count : 0); i++) {
    const start = slots?.[2*i], end = slots?.[2*i+1];
    Groups.push(Object.freeze(end === undefined
      ? { Success:false, Value:'', Index:0, Length:0 }
      : { Success:true, Value:input.slice(start,end), Index:start, Length:end-start }));
  }
  Object.defineProperty(Groups,'Count',{ value:Groups.length });
  return Object.freeze({ ...Groups[0], Groups:Object.freeze(Groups) });
}

function replace(program,input,replacement,check) {
  if (typeof replacement !== 'string') throw new TypeError('Expected regex replacement string');
  let output = '', offset = 0, copied = 0;
  function append(text) {
    if (output.length + text.length > 1048576) throw new RangeError('String limit');
    output += text;
  }
  while (offset <= input.length) {
    const slots = search(program,input,offset,check,true);
    if (!slots) break;
    const [start,end] = slots;
    append(input.slice(copied,start));
    for (let i = 0; i < replacement.length; i++) {
      check();
      const ch = replacement[i];
      if (ch !== '$') { append(ch); continue; }
      const token = replacement[i+1];
      if (token === '$') { append('$'); i++; continue; }
      let group;
      if (token === '&') { group = 0; i++; }
      else if (token && /[0-9]/.test(token)) {
        const from = i;
        while (i+1 < replacement.length && /[0-9]/.test(replacement[i+1])) { check(); i++; }
        group = Number(replacement.slice(from+1,i+1));
        if (group > program.groups) { append(replacement.slice(from,i+1)); continue; }
      } else { append('$'); continue; }
      const a = slots[2*group], b = slots[2*group+1];
      if (b !== undefined) append(input.slice(a,b));
    }
    copied = end;
    offset = end + (start === end ? 1 : 0);
  }
  append(input.slice(copied));
  return output;
}

export function regex({ tick }) {
  function Regex(pattern,options = 0,timeout) {
    if (typeof pattern !== 'string' || !Number.isInteger(options) || ![0,1,8,9].includes(options))
      throw new TypeError('Expected regex pattern and supported RegexOptions');
    const ms = timeout === undefined ? -1 : timeout?.TotalMilliseconds;
    if (ms !== -1 && (!Number.isFinite(ms) || ms <= 0 || ms > 2147483646))
      throw new Thrown({ Name:'ArgumentOutOfRangeException', Message:'Invalid regex timeout' });
    const program = compile(pattern,tick,options);
    function budget(input) {
      if (typeof input !== 'string') throw new TypeError('Expected regex input string');
      if (ms === -1) return tick;
      const deadline = Date.now() + ms;
      return () => {
        tick();
        if (Date.now() >= deadline)
          throw new Thrown({ Name:'RegexMatchTimeoutException', Message:'Regex timeout' });
      };
    }
    return Object.freeze({
      IsMatch:input => Boolean(search(program,input,0,budget(input),false)),
      Match:input => result(input,search(program,input,0,budget(input),true),program.groups),
      Replace:(input,replacement) => replace(program,input,replacement,budget(input)),
    });
  }
  const methods = Object.freeze({
    IsMatch:(input,pattern,options,timeout) => Regex(pattern,options,timeout).IsMatch(input),
    Match:(input,pattern,options,timeout) => Regex(pattern,options,timeout).Match(input),
    Replace:(input,pattern,replacement,options,timeout) => Regex(pattern,options,timeout).Replace(input,replacement),
  });
  return { globals:{ Regex:methods, RegexOptions }, classes:{ Regex } };
}
