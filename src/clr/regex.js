import { Thrown } from '../runtime/errors.js';
import { registerFormatter } from './system/strings.js';

const RegexOptions = Object.freeze({ None:0, IgnoreCase:1, Compiled:8 });
const word = ch => ch !== undefined && /[\p{L}\p{Mn}\p{Nd}\p{Pc}]/u.test(ch);
const groupCollections = new WeakMap();

// Compile a limited pattern into a Thompson NFA. Each state is visited at most
// once per input position, even for nested repetitions or ambiguous alternatives.
function compile(pattern, tick, options) {
  if (pattern.length > 1024) throw new RangeError('Regex pattern limit');
  let i = 0, states = 0, unnamed = 0, captures = 0, ignoreCase = Boolean(options & RegexOptions.IgnoreCase);
  const named = new Map();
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
      let number, name;
      if (take('?')) {
        if (take('<') || take("'")) {
          const end = pattern[i-1] === '<' ? '>' : "'";
          const start = i;
          if (!word(pattern[i]) || /\p{Nd}/u.test(pattern[i])) invalid();
          while (word(pattern[i])) { tick(); i++; }
          name = pattern.slice(start,i);
          if (!take(end)) invalid();
          if (!named.has(name)) named.set(name,undefined);
        } else {
          if (take('i')) {
            ignoreCase = true;
            if (take(')')) return next => next;
          }
          if (!take(':')) invalid();
        }
      } else number = ++unnamed;
      if ((number || name) && ++captures > 64) throw new RangeError('Regex group limit');
      const declaration = captures;
      const group = alternatives(depth + 1);
      if (!take(')')) invalid();
      ignoreCase = outer;
      if (!number && !name) return group;
      return next => {
        const index = 2 * (number ?? named.get(name));
        // Nested declarations with the same name share a public group but
        // must not overwrite each other's pending start position.
        const open = name ? 2 * captures + 1 + declaration : index;
        return state({save:open,next:group(state({save:index+1,open,next}))});
      };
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
  const build = pattern ? alternatives(0) : next=>next;
  if (i !== pattern.length) invalid();
  // .NET assigns numbers to unnamed groups before named groups, regardless
  // of declaration order. Resolve names before emitting any NFA states.
  const names = Array.from({length:unnamed+1},(_,n)=>String(n));
  for (const name of named.keys()) {
    named.set(name,names.length);
    names.push(name);
  }
  const numbers = new Map(names.map((name,index)=>[name,index]));
  return {start:build({accept:true}),groups:names.length-1,names,numbers};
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
        best.history = slots.history;
        best[1] = i;
        break;
      }
      if (node.edges) {
        for (let j = node.edges.length - 1; j >= 0; j--) active.push({ node:node.edges[j], slots });
      } else if (node.save !== undefined) {
        const saved = capture ? slots.slice() : slots;
        if (capture) {
          saved[node.save] = i;
          // Paths share immutable tails. Repeating a group must not copy all
          // previous captures every time, or retain captures of losing paths.
          if (node.open !== undefined) saved[node.save-1] = saved[node.open];
          if (capture === 'history') saved.history = node.open !== undefined
            ? {group:node.save >> 1,start:saved[node.save-1],end:i,previous:slots.history}
            : slots.history;
        }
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

function collection(items) {
  Object.defineProperty(items,'Count',{value:items.length});
  return Object.freeze(items);
}

function captureValue(input,start,end,fields) {
  const Value = end === undefined ? '' : input.slice(start,end);
  const value = Object.freeze({Value,Index:start ?? 0,Length:Value.length,ToString:()=>Value,...fields});
  registerFormatter(value,()=>Value);
  return value;
}

const captureTypes = ['Capture','System.Text.RegularExpressions.Capture'];
const groupTypes = ['Group','System.Text.RegularExpressions.Group',...captureTypes];
const matchTypes = ['Match','System.Text.RegularExpressions.Match',...groupTypes];

function result(input, slots, program, check, tag) {
  const Groups = [];
  const history = [];
  for (let item = slots?.history; item; item = item.previous) {
    check();
    (history[item.group] ??= []).push(captureValue(input,item.start,item.end));
  }
  if (slots) history[0] = [captureValue(input,slots[0],slots[1])];
  for (let i = 0; i <= (slots ? program.groups : 0); i++) {
    check();
    const start = slots?.[2*i], end = slots?.[2*i+1];
    const Captures = collection((history[i] ?? []).reverse());
    for (const capture of Captures) tag?.(capture,...captureTypes);
    tag?.(Captures,'CaptureCollection','System.Text.RegularExpressions.CaptureCollection');
    const group = captureValue(input,start,end,{Success:end !== undefined, Name:program.names[i], Captures});
    tag?.(group,...groupTypes);
    Groups.push(group);
  }
  tag?.(Groups,'GroupCollection','System.Text.RegularExpressions.GroupCollection');
  groupCollections.set(Groups,program.numbers);
  const match = Object.freeze({...Groups[0],Groups:collection(Groups)});
  tag?.(match,...matchTypes);
  registerFormatter(match,()=>match.Value);
  return match;
}

function position(input,start) {
  if (!Number.isInteger(start) || start < 0 || start > input.length)
    throw new RangeError('Invalid regex start position');
  return start;
}

function* scan(program,input,check,start,count,mode) {
  let offset = position(input,start);
  if (!Number.isInteger(count) || count < -1 || count > 2147483647)
    throw new RangeError('Invalid regex count');
  while (offset <= input.length && count !== 0) {
    const slots = search(program,input,offset,check,mode);
    if (!slots) break;
    yield slots;
    if (count > 0) count--;
    offset = slots[1] + (slots[0] === slots[1] ? 1 : 0);
  }
}

function split(program,input,check,count = 0,start = 0) {
  if (!Number.isInteger(count) || count < 0 || count > 2147483647)
    throw new RangeError('Invalid regex split count');
  const parts = [];
  let copied = 0, total = 0;
  function add(from,to) {
    check();
    total += to-from;
    if (total > 1048576) throw new RangeError('String limit');
    parts.push(input.slice(from,to));
  }
  // Captured delimiters are returned but do not consume the split count.
  for (const slots of scan(program,input,check,start,count-1,true)) {
    add(copied,slots[0]);
    for (let i = 2; i <= 2*program.groups; i += 2)
      if (slots[i+1] !== undefined) add(slots[i],slots[i+1]);
    copied = slots[1];
  }
  add(copied,input.length);
  Object.defineProperty(parts,Symbol.for('csharp.arrayType'),{value:'string[]'});
  return parts;
}

function replace(program,input,replacement,check,tag,count = -1,startAt = 0) {
  const evaluator = typeof replacement === 'function';
  if (!evaluator && typeof replacement !== 'string') throw new TypeError('Expected regex replacement string or evaluator');
  let output = '', copied = 0;
  function append(text) {
    if (typeof text !== 'string') throw new TypeError('Expected a string from regex evaluator');
    if (output.length + text.length > 1048576) throw new RangeError('String limit');
    output += text;
  }
  for (const slots of scan(program,input,check,startAt,count,evaluator ? 'history' : true)) {
    const [start,end] = slots;
    append(input.slice(copied,start));
    copied = end;
    if (evaluator) {
      append(replacement(result(input,slots,program,check,tag)) ?? '');
      continue;
    }
    for (let i = 0; i < replacement.length; i++) {
      check();
      const ch = replacement[i];
      if (ch !== '$') { append(ch); continue; }
      const token = replacement[i+1];
      if (token === '$') { append('$'); i++; continue; }
      let group;
      if (token === '&') { group = 0; i++; }
      else if (token === '{') {
        let end = i+2;
        while (word(replacement[end])) { check(); end++; }
        if (replacement[end] !== '}') { append('$'); continue; }
        const key = replacement.slice(i+2,end);
        group = /^[0-9]+$/.test(key) ? Number(key) : program.numbers.get(key);
        if (group > program.groups) group = undefined;
        if (group === undefined) append(replacement.slice(i,end+1));
        i = end;
        if (group === undefined) continue;
      }
      else if (token && /[0-9]/.test(token)) {
        const from = i;
        while (i+1 < replacement.length && /[0-9]/.test(replacement[i+1])) { check(); i++; }
        group = Number(replacement.slice(from+1,i+1));
        if (group > program.groups) { append(replacement.slice(from,i+1)); continue; }
      } else { append('$'); continue; }
      const a = slots[2*group], b = slots[2*group+1];
      if (b !== undefined) append(input.slice(a,b));
    }
  }
  append(input.slice(copied));
  return output;
}

export function regex({ tick, tag }) {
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
      IsMatch(input,start = 0) {
        const check = budget(input);
        return Boolean(search(program,input,position(input,start),check,false));
      },
      Match(input,start = 0) {
        const check = budget(input);
        return result(input,search(program,input,position(input,start),check,'history'),program,check,tag);
      },
      Matches(input,start = 0) {
        const check = budget(input);
        const matches = collection(Array.from(scan(program,input,check,start,-1,'history'),
          slots=>result(input,slots,program,check,tag)));
        tag?.(matches,'MatchCollection','System.Text.RegularExpressions.MatchCollection');
        return matches;
      },
      Split:(input,count,start) => split(program,input,budget(input),count,start),
      Replace:(input,replacement,count,start) => replace(program,input,replacement,budget(input),tag,count,start),
      GetGroupNames:()=>program.names.slice(),
      GetGroupNumbers:()=>Array.from(program.numbers.values()),
      GroupNumberFromName:name=>program.numbers.get(name) ?? -1,
      GroupNameFromNumber:number=>Number.isInteger(number) && number >= 0 && number <= program.groups
        ? program.names[number] : '',
    });
  }
  const methods = Object.freeze({
    IsMatch:(input,pattern,options,timeout) => Regex(pattern,options,timeout).IsMatch(input),
    Match:(input,pattern,options,timeout) => Regex(pattern,options,timeout).Match(input),
    Matches:(input,pattern,options,timeout) => Regex(pattern,options,timeout).Matches(input),
    Split:(input,pattern,options,timeout) => Regex(pattern,options,timeout).Split(input),
    Replace:(input,pattern,replacement,options,timeout) => Regex(pattern,options,timeout).Replace(input,replacement),
  });
  const missing = captureValue('',undefined,undefined,{Success:false,Name:'',Captures:collection([])});
  tag?.(missing,...groupTypes);
  return {
    globals:{ Regex:methods, RegexOptions }, classes:{ Regex },
    index(target,key) {
      const numbers = groupCollections.get(target);
      if (!numbers) return;
      // Group names are data, including names such as Count and __proto__.
      // Never use a supplied name as a JavaScript property key.
      const number = typeof key === 'string' ? numbers.get(key) : key;
      const value = Number.isInteger(number) && number >= 0 && number < target.length ? target[number] : missing;
      return {type:'Group',get:()=>value};
    }
  };
}
