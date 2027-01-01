import { isReference } from './references.js';

const generics = new WeakSet();
const events = new WeakMap();
const typedMethods = new WeakMap();
const contextualMethods = new WeakMap();

// Internal CLR operations may need both the declared and boxed argument
// types and may supply a result type. Ordinary host methods see values only.
export function withCallContext(fn,invoke) {
  contextualMethods.set(fn,invoke);
  return fn;
}

// Internal CLR overloads can request argument types without passing syntax
// nodes to a host function or changing the ordinary JS calling convention.
export function withArgumentTypes(fn,typedFn) {
  typedMethods.set(fn,typedFn);
  return fn;
}

export function genericMethod(fn) {
  if (typeof fn !== 'function') throw new TypeError('Expected a generic method');
  const wrapper = function(types,...args) { return Reflect.apply(fn,this,[types,...args]); };
  generics.add(wrapper);
  return wrapper;
}

export function hostEvent(subscribe) {
  if (typeof subscribe !== 'function') throw new TypeError('Expected a subscription function');
  const token = Object.freeze(Object.create(null));
  events.set(token,subscribe);
  return token;
}

const budgeted = new WeakMap();
export function withBudget(fn,invoke) {
  budgeted.set(fn,invoke);
  return fn;
}

export function hostBindings(budget) {
  let handlers = [], subscribing = 0;
  // Method groups can escape through return values, static fields and lazy
  // sequences. Keep identity stable within an entry, and revoke them with it.
  const scopes = new WeakMap(), cooperative = new WeakMap(), alternatives = new WeakMap();
  function register(receiver,name,implementation) {
    let methods = cooperative.get(receiver);
    if (!methods) cooperative.set(receiver,methods=new WeakMap());
    methods.set(receiver[name],implementation);
  }
  function scoped(fn,invoke) {
    const wrapped = budget.bindHost(invoke);
    if (generics.has(fn)) generics.add(wrapped);
    if (typedMethods.has(fn)) typedMethods.set(wrapped,budget.bindHost(typedMethods.get(fn)));
    if (contextualMethods.has(fn)) contextualMethods.set(wrapped,budget.bindHost(contextualMethods.get(fn)));
    return wrapped;
  }
  function bind(fn,receiver) {
    const signal = budget.entrySignal();
    let bound = scopes.get(signal);
    if (!bound) scopes.set(signal,bound=new WeakMap());
    let cache = bound.get(receiver);
    if (!cache) bound.set(receiver,cache = new WeakMap());
    if (!cache.has(fn)) {
      const managed = budgeted.get(fn);
      const wrapped = scoped(fn,managed ? (...args)=>managed(args,budget) : (...args)=>Reflect.apply(fn,receiver,args));
      const alternative = cooperative.get(receiver)?.get(fn);
      if (alternative) alternatives.set(wrapped,scoped(alternative,alternative));
      cache.set(fn,wrapped);
    }
    return cache.get(fn);
  }
  function eventRef(target,descriptor) {
    const token = descriptor?.value;
    const subscribe = events.get(token);
    if (!subscribe) return;
    return {
      get() { throw new Error('Events only support += and -='); },
      event(op,fn) {
        if (typeof fn !== 'function') throw new TypeError('Expected event handler');
        const owner = budget.entrySignal?.();
        if (owner?.aborted) throw new Error('Instance disposed');
        if (op === '+=') {
          if (handlers.length + subscribing >= 1024) throw new RangeError('Event handler limit');
          // A shared delegate may belong to a different entry than the one
          // subscribing. Give each registration a distinct, revocable listener.
          function listener(...args) {
            if (owner?.aborted) throw new Error('Instance disposed');
            return Reflect.apply(fn,this,args);
          }
          let remove;
          subscribing++;
          try { remove = Reflect.apply(subscribe,target,[listener]); }
          finally { subscribing--; }
          if (typeof remove !== 'function') throw new TypeError('Expected unsubscribe function');
          // Host code can dispose the entry synchronously inside subscribe.
          if (owner?.aborted) {
            remove();
            throw new Error('Instance disposed');
          }
          handlers.push({owner,token,target,fn,remove});
        } else {
          const index = handlers.findLastIndex(h=>h.owner === owner && h.token === token && h.target === target && h.fn === fn);
          if (index >= 0) {
            const [{remove}] = handlers.splice(index,1);
            remove();
          }
        }
      }
    };
  }
  function dispose(owner) {
    // Detach before invoking host code: an unsubscribe may dispose a sibling
    // or the entire session. Cleanup must still run once, in reverse order.
    const pending = owner ? handlers.filter(h=>h.owner===owner) : handlers;
    handlers = owner ? handlers.filter(h=>h.owner!==owner) : [];
    const errors = [];
    while (pending.length) {
      const {remove} = pending.pop();
      try { remove(); } catch (e) { errors.push(e); }
    }
    if (errors.length) throw new AggregateError(errors,'Event cleanup failed');
  }
  return {bind,eventRef,dispose,register,alternatives};
}

export function hostCall(fn,args,types,context = {}) {
  const typed = typedMethods.get(fn);
  const contextual = contextualMethods.get(fn);
  const hints = args[Symbol.for('csharp.hints')] ?? [];
  const result = contextual ? contextual(context,hints,...args)
    : typed ? typed(hints.map(h=>h.type),...args)
    : generics.has(fn) ? fn(Object.freeze([...(types ?? [])]),...args) : fn(...args);
  if (isReference(result)) throw new TypeError('References require ref or out parameters');
  return result;
}
