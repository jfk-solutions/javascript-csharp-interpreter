import { Thrown } from './errors.js';

// Only branches that can suspend require a continuation. Ordinary subtrees
// still use the synchronous evaluator (including its access checks).
const suspends = new WeakMap();
const yielded = Symbol('yield return');
function asynchronous(node) {
  if (!node || typeof node !== 'object') return false;
  if (!suspends.has(node)) {
    const nested = node.kind === 'lambda' || node.kind === 'function' || node.kind === 'literal';
    suspends.set(node, !nested && (node.awaited || node.kind === 'yield' || node.op === 'await' || Object.values(node).some(asynchronous)));
  }
  return suspends.get(node);
}

const literal = (value, numericType) => ({kind:'literal',value,numericType});

// A host promise or custom awaiter may never complete. One listener per
// instance releases all outstanding waits when the host disposes the script.
const waiters = new WeakMap();
function suspended(task,signal) {
  let pending = waiters.get(signal);
  if (!pending) {
    pending = new Set();
    waiters.set(signal,pending);
    signal.addEventListener('abort',() => {
      for (const reject of pending) reject(new Error('Instance disposed'));
      pending.clear();
    },{once:true});
  }
  return new Promise((resolve,reject) => {
    if (signal.aborted) reject(new Error('Instance disposed'));
    else pending.add(reject);
    Promise.prototype.then.call(task,
      value => { if (pending.delete(reject)) resolve(value); },
      error => { if (pending.delete(reject)) reject(error); });
  });
}

export function asyncBody(p, body, locals) {
  const {evaluate,statement,scope,tick,capture} = p;
  const caught = [];

  function* awaitValue(value) {
    if (value instanceof Promise) return yield value;
    const getAwaiter = p.member(value,'GetAwaiter',{call:true,optional:true})?.get();
    if (typeof getAwaiter !== 'function') throw new TypeError('Expected task or awaitable');
    const awaiter = getAwaiter();
    const completed = p.member(awaiter,'IsCompleted').get();
    if (typeof completed !== 'boolean') throw new TypeError('Expected boolean IsCompleted');
    if (!completed) {
      const schedule = p.member(awaiter,'UnsafeOnCompleted',{call:true,optional:true})?.get()
        ?? p.member(awaiter,'OnCompleted',{call:true}).get();
      // The callback only signals readiness. GetResult and the continuation
      // execute inside the original invocation's budget, even for host events.
      yield new Promise((resolve,reject) => {
        const registration = schedule(() => resolve());
        if (registration instanceof Promise) Promise.prototype.then.call(registration,undefined,reject);
      });
    }
    return p.member(awaiter,'GetResult',{call:true}).get()();
  }

  function* expression(node, frame, type, context = {}) {
    if (!asynchronous(node)) return evaluate(node,frame,type,context);
    tick();
    const run = child => expression(child,frame);
    const reduced = {...node};
    function* sequence(nodes) {
      const result = [];
      for (const arg of nodes) {
        if (arg.modifier) throw new Error('By-reference argument across await');
        result.push({...literal(yield* run(arg)),argName:arg.argName});
      }
      return result;
    }
    switch (node.kind) {
      case 'unary':
        if (node.op === 'await') {
          return yield* awaitValue(yield* run(node.arg));
        }
        reduced.arg = literal(yield* run(node.arg));
        break;
      case 'cast': case 'is':
        reduced.arg = literal(yield* run(node.arg));
        break;
      case 'binary': {
        const left = yield* run(node.left);
        if ((node.op === '&&' && !left) || (node.op === '||' && left) || (node.op === '??' && left != null))
          return left;
        reduced.left = literal(left);
        reduced.right = literal(yield* run(node.right));
        break;
      }
      case 'conditional':
        return yield* expression((yield* run(node.test)) ? node.yes : node.no,frame,type);
      case 'assign': {
        if (node.left.kind === 'tuple') {
          reduced.right = literal(yield* run(node.right));
          break;
        }
        let left = node.left;
        if (asynchronous(left)) {
          left = {...left,target:literal(yield* run(left.target))};
          if (left.args) left.args = yield* sequence(left.args);
        }
        const ref = p.reference(left,frame);
        if (!ref.set) throw new Error('Invalid assignment');
        let value;
        if (node.op !== '=') value = ref.get();
        if (node.op === '??=' && value != null) return value;
        const rhs = yield* expression(node.right,frame,ref.type);
        if (node.op === '=' || node.op === '??=') value = rhs;
        else value = evaluate({kind:'binary',op:node.op.slice(0,-1),
          left:literal(value,ref.type),right:literal(rhs)},frame);
        ref.set(value);
        return value;
      }
      case 'throw': throw new Thrown(yield* run(node.expr));
      case 'member': case 'index':
        reduced.target = literal(yield* run(node.target));
        if (node.optional && reduced.target.value == null) return null;
        if (node.args) reduced.args = yield* sequence(node.args);
        break;
      case 'call': {
        const fn = yield* expression(node.callee,frame,undefined,{call:true});
        if (fn == null && node.callee.optional) return null;
        reduced.callee = literal(fn);
        reduced.args = yield* sequence(node.args);
        break;
      }
      case 'new': case 'with': {
        if (node.arg) reduced.arg = literal(yield* run(node.arg));
        if (node.args) reduced.args = yield* sequence(node.args);
        if (node.sizes) reduced.sizes = yield* sequence(node.sizes);
        if (!asynchronous(node.init)) break;
        if (node.sizes) {
          function* elements(items) {
            const result = [];
            for (const item of items) {
              if (item.kind === 'array') result.push({...item,items:yield* elements(item.items)});
              else result.push(literal(yield* run(item)));
            }
            return result;
          }
          reduced.init = yield* elements(node.init);
          break;
        }
        const value = evaluate({...reduced,init:[]},frame,type,context);
        for (let item of node.init) {
          if (asynchronous(item)) {
            if (item.kind === 'assign') {
              let left = item.left;
              if (left.args) left = {...left,args:yield* sequence(left.args)};
              item = {...item,left,right:literal(yield* run(item.right))};
            } else if (item.kind === 'array') item = {...item,items:yield* sequence(item.items)};
            else item = {...literal(yield* run(item)),name:item.name};
          }
          p.initialize(value,[item],frame,node.anonymous);
        }
        return value;
      }
      case 'array': case 'tuple':
        reduced.items = yield* sequence(node.items);
        break;
      case 'switch': {
        const value = yield* run(node.arg);
        for (const arm of node.arms) {
          const inner = scope(frame);
          if (p.match(arm.pattern,value,inner) && (!arm.guard || (yield* expression(arm.guard,inner))))
            return yield* expression(arm.expr,inner,type);
        }
        throw new Thrown({Message:'No matching switch arm',Name:'SwitchExpressionException'});
      }
      case 'interpolate':
        reduced.parts = [];
        for (const part of node.parts)
          reduced.parts.push(typeof part === 'string' ? part : {...part,expr:literal(yield* run(part.expr))});
        break;
      default: throw new Error('Unsupported await in ' + node.kind);
    }
    return evaluate(reduced,frame,type,context);
  }

  function* acquire(node,frame,resources) {
    for (const item of node.resource.items ?? [node.resource]) {
      const value = yield* expression(item.expr ?? item.init,frame,item.type);
      if (value != null) resources.push({value,awaited:node.awaited});
      if (item.kind === 'var') p.bind(item,value,frame);
    }
  }

  function* block(items, frame) {
    const resources = [], labels = new Map();
    items.forEach((item,index) => {
      if (item.kind === 'function') p.localFunction(item,frame);
      if (item.kind === 'label') labels.set(item.name,index);
    });
    try {
      for (let i=0; i<items.length; i++) {
        const item = items[i];
        if (item.kind === 'using' && !item.body) yield* acquire(item,frame,resources);
        else {
          const result = yield* execute(item,frame);
          if (result?.flow === 'goto' && labels.has(result.name)) i = labels.get(result.name) - 1;
          else if (result) return result;
        }
      }
    } finally {
      while (resources.length) {
        const {value,awaited} = resources.pop();
        if (awaited) yield* awaitValue(p.member(value,'DisposeAsync',{call:true}).get()());
        else p.dispose([value]);
      }
    }
  }

  function* execute(node,frame) {
    if (node.kind === 'throw' && !node.expr && caught.length) throw caught.at(-1);
    // Keep catch context through nested blocks even when they don't suspend.
    if (!asynchronous(node) && !(caught.length && node.kind === 'block')) return statement(node,frame);
    tick();
    const run = child => expression(child,frame);
    switch (node.kind) {
      case 'block': return yield* block(node.items,scope(frame));
      case 'label': return yield* execute(node.body,frame);
      case 'declarations': return yield* block(node.items,frame);
      case 'var': {
        const hint = {};
        const value = yield* expression(node.init,frame,node.type,hint);
        p.bind(node.type === 'var' && hint.type ? {...node,type:hint.type} : node,value,frame);
        break;
      }
      case 'expr': yield* run(node.expr); break;
      case 'expressions':
        for (const item of node.items) yield* run(item);
        break;
      case 'return': return {value:yield* run(node.expr)};
      case 'yield':
        if (!node.expr) return {flow:'stop'};
        yield {[yielded]:true,value:yield* run(node.expr)};
        break;
      case 'throw': throw new Thrown(yield* run(node.expr));
      case 'if': {
        const branch = (yield* run(node.test)) ? node.yes : node.no;
        if (branch) return yield* execute(branch,frame);
        break;
      }
      case 'for': case 'while': case 'do': {
        const inner = scope(frame);
        if (node.init) yield* execute(node.init,inner);
        let first = node.kind === 'do';
        while (first || !node.test || (yield* expression(node.test,inner))) {
          first = false;
          const result = yield* execute(node.body,inner);
          if (result?.label && result.label !== node.label) return result;
          if (result?.flow === 'break') break;
          if (result && result.flow !== 'continue') return result;
          for (const update of node.update ?? []) yield* expression(update,inner);
        }
        break;
      }
      case 'foreach': {
        const source = yield* run(node.source);
        if (node.awaited) {
          const it = p.member(source,'GetAsyncEnumerator',{call:true}).get()();
          try {
            for (;;) {
              const next = yield* awaitValue(p.member(it,'MoveNextAsync',{call:true}).get()());
              if (typeof next !== 'boolean') throw new TypeError('Expected boolean from MoveNextAsync');
              if (!next) break;
              const inner = scope(frame);
              p.bind(node,p.member(it,'Current').get(),inner);
              const result = yield* execute(node.body,inner);
              if (result?.label && result.label !== node.label) return result;
              if (result?.flow === 'break') break;
              if (result && result.flow !== 'continue') return result;
            }
          } finally {
            const dispose = p.member(it,'DisposeAsync',{call:true,optional:true})?.get();
            if (dispose) yield* awaitValue(dispose());
          }
          break;
        }
        for (let value of p.iterable(source)) {
          const inner = scope(frame);
          if (source instanceof Map && !node.names) value = {Key:value[0],Value:value[1]};
          p.bind(node,value,inner);
          const result = yield* execute(node.body,inner);
          if (result?.label && result.label !== node.label) return result;
          if (result?.flow === 'break') break;
          if (result && result.flow !== 'continue') return result;
        }
        break;
      }
      case 'switch': {
        let value = yield* run(node.test), defaultOnly = false;
        for (;;) {
          let selected, fallback;
          search: for (const section of node.sections) {
            for (const label of section.labels) {
              tick();
              if (label.fallback) fallback = section;
              else if (!defaultOnly) {
                const inner = scope(frame);
                if (p.match(label.pattern,value,inner) && (!label.guard || (yield* expression(label.guard,inner)))) {
                  selected = {body:section.body,inner};
                  break search;
                }
              }
            }
          }
          if (!selected && !fallback) return;
          const result = yield* execute(selected?.body ?? fallback.body,selected?.inner ?? frame);
          if (result?.label && result.label !== node.label) return result;
          if (result?.flow === 'break') return;
          if (result?.flow !== 'goto' || result.name) return result;
          value = result.value;
          defaultOnly = result.fallback;
        }
      }
      case 'try':
        try {
          return yield* execute(node.body,frame);
        } catch (error) {
          if (!(error instanceof Thrown)) throw error;
          for (const clause of node.catches) {
            if (clause.type && !p.isType(error.value,clause.type)) continue;
            const inner = scope(frame);
            if (clause.name) p.declare(inner,clause.name,error.value,clause.type);
            if (clause.guard && !evaluate(clause.guard,inner)) continue;
            caught.push(error);
            try { return yield* execute(clause.body,inner); }
            finally { caught.pop(); }
          }
          throw error;
        } finally {
          if (node.cleanup) yield* execute(node.cleanup,frame);
        }
      case 'using': return yield* block([{...node,body:null},node.body],scope(frame));
      case 'checked': case 'unchecked': {
        const inner = scope(frame);
        inner.checked = node.kind === 'checked';
        return yield* execute(node.body,inner);
      }
      default: throw new Error('Unsupported async statement: ' + node.kind);
    }
  }

  // Start synchronously. A yielded promise is the only suspension point.
  // Never run the script itself inside the host promise callback unguarded.
  async function drive(iterator,method = 'next') {
    const resume = capture();
    let step = iterator[method]();
    while (!step.done) {
      if (step.value?.[yielded]) return step;
      if (!(step.value instanceof Promise)) throw new TypeError('Expected task');
      let value, method = 'next';
      try { value = await suspended(step.value,p.signal); }
      catch (error) { value = error; method = 'throw'; }
      step = resume(() => iterator[method](value));
    }
    return step;
  }
  if (body.iterator) {
    return Object.freeze({GetAsyncEnumerator() {
      const iterator = execute(body,locals);
      let busy = false, current;
      async function advance(method) {
        tick();
        if (busy) throw new Error('Enumerator is already running');
        busy = true;
        try {
          const step = await drive(iterator,method);
          current = step.done ? undefined : step.value.value;
          return !step.done;
        } finally { busy = false; }
      }
      return Object.freeze({
        get Current() { return current; },
        MoveNextAsync: () => advance('next'),
        DisposeAsync: () => advance('return')
      });
    }});
  }
  const task = drive(execute(body,locals)).then(step => step.value?.value);
  task.catch(() => {});
  return task;
}
