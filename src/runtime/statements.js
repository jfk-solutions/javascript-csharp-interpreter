import { locatedGenerator } from './locations.js';
import { isDeferred, iterate, listStates, typedEnumerables } from '../clr/sequence.js';
import { Thrown, makeException } from './errors.js';
import { aliasCell, bind as bindParameters, cell, select } from './bindings.js';
import { simple } from './types.js';
import { canonical, widening } from './generics.js';
import { itemType } from './patterns.js';
import { spanAccess } from './spans.js';
import { deconstruction } from './deconstruction.js';
import { disposal } from './disposal.js';
import { boxedAt } from './boxing.js';
import {runIntLoop} from './int-loop.js';

// A statement returns undefined for ordinary fall-through. All other results
// travel up the statement tree until consumed by their matching construct.
export function statements(p) {
  const execute = p.diagnostics ? locatedGenerator(executeNode) : executeNode;
  const {unpack,prepare} = deconstruction(p);
  const disposeResource = disposal(p);
  const {tick, evaluate, match, scope, invokeBody, declare, member, isType, defaultValue} = p;
  let handlers = {caught:[]};

  function condition(expr,locals) {
    return p.condition(evaluate(expr,locals),locals);
  }

  function alias(node, ref, locals) {
    const type = node.type === 'var' ? ref.type : node.type;
    if (locals.bindings.has(node.name)) throw new Error('Duplicate local '+node.name);
    const binding = aliasCell(type,ref,node.modifier!=='ref',p.copyValue);
    if (!node.init) delete binding.rebind;
    locals.bindings.set(node.name,binding);
  }

  function bindLocal(locals,name,value,type,constant,sourceType) {
    const local = declare(locals,name,value,type,constant,undefined,sourceType);
    const shared = locals.parent?.switchBindings;
    if (shared?.has(name)) shared.set(name,local);
    return local;
  }

  function bind(node, value, locals, sourceType) {
    if (!node.names) return bindLocal(locals,node.name,value,node.type,node.constant,sourceType);
    const parts = unpack(value,node.names.length,sourceType,locals.owner ?? p.scriptType(locals.receiver));
    node.names.forEach(({type,name},i) => {
      if (name !== '_') bindLocal(locals,name,parts.values[i],!type || type === 'var' ? parts.types?.[i] ?? type : type);
    });
  }

  function localFunction(node, locals) {
    const fn = p.callback((args,names,context) => {
      const frame = scope(locals);
      frame.referenceResult = undefined;
      if (context?.requestReference || node.modifier === 'ref' && context?.receiverNode) {
        if (node.modifier !== 'ref' && !(context.readonly && node.modifier === 'ref readonly'))
          throw new TypeError('Expected a writable ref return');
        frame.referenceResult = context;
      }
      const owner = frame.owner ?? p.scriptType(frame.receiver);
      const method = p.resolveMethod(node,args,names,context?.types,owner);
      if (!method) throw new TypeError('Invalid type arguments for '+node.name);
      frame.result = method.result;
      if (method.body?.async && method.body.iterator) frame.iteratorParameters = method.parameters;
      if (context) {
        context.type = method.result;
        context.typeOwner = owner;
      }
      bindParameters(frame,select([method],args,names,isType,p.scriptType,owner),evaluate,declare);
      return invokeBody(method.body,frame,context);
    },node.parameters.length);
    p.extraLevels.set(fn,[{owner:locals.owner ?? p.scriptType(locals.receiver),methods:[node]}]);
    declare(locals,node.name,fn).localMethod = node;
  }

  function acquire(node, locals, resources) {
    if (node.awaited) throw new Error('Async disposal is unavailable');
    const {resource} = node;
    for (const item of resource.items ?? [resource]) {
      let value;
      if (item.kind === 'var') {
        // Dispose the converted local, not the source of the initializer.
        const cell = variable(item,locals);
        delete cell.set;
        value = cell.get();
      } else {
        // The expression form captures a temporary even when its operand is
        // an existing variable. A struct therefore gets an independent copy.
        const hint = {};
        value = p.copyValue(evaluate(item.expr,locals,undefined,hint),hint.type);
      }
      if (value != null) resources.push(value);
    }
  }

  function dispose(resources, failure) {
    while (resources.length) {
      const resource = resources.pop();
      try {
        tick();
        disposeResource(resource);
      } catch (error) {
        if (!failure || failure instanceof Thrown) {
          failure = error;
          if (resources.length) failure = search(error) ?? error;
        }
      }
    }
    if (failure) throw failure;
  }

  // Consecutive labels share one destination and one scope checkpoint.
  function registerLabels(labels,item,index) {
    const target = {index};
    for (let label = item; label.kind === 'label'; label = label.body) {
      if (labels.has(label.name)) throw new Error('Duplicate label ' + label.name);
      labels.set(label.name,target);
    }
  }

  function rewind(label,index,locals,resources) {
    if (label.index > index) return;
    // Keep cells declared before the label, including their latest writes.
    if (label.bindings < locals.bindings.size) {
      let count = 0;
      for (const name of locals.bindings.keys()) {
        tick();
        if (count++ >= label.bindings) locals.bindings.delete(name);
      }
    }
    if (resources?.length > label.resources) return resources.splice(label.resources);
  }

  function* block(items, locals) {
    let resources, labels, fatal;
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      if (item.kind === 'function') localFunction(item,locals);
      if (item.kind === 'label') registerLabels(labels ??= new Map(),item,index);
    }
    try {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'label') {
          const label = labels.get(item.name);
          label.bindings = locals.bindings.size;
          label.resources = resources?.length ?? 0;
        }
        if (item.kind === 'using' && !item.body) {
          acquire(item,locals,resources ??= []);
          continue;
        }
        const result = yield* execute(item,locals);
        if (result?.flow === 'goto' && labels?.has(result.name)) {
          const label = labels.get(result.name);
          const leaving = rewind(label,i,locals,resources);
          if (leaving) dispose(leaving);
          i = label.index - 1;
        } else if (result) return result;
      }
    } catch (error) {
      if (resources?.length) fatal = search(error);
      throw error;
    } finally { if (resources) dispose(resources,fatal); }
  }

  function variable(node,locals) {
    if (node.type.endsWith('*') || node.type.startsWith('delegate*')) throw new Error('Unsupported unsafe pointer');
    if (node.modifier) return alias(node,p.reference(node.init.arg,locals,node.modifier==='ref readonly'),locals);
    const hint = {};
    const value = node.init ? evaluate(node.init,locals,node.type,hint) : defaultValue(node.type);
    const type = node.type === 'var' && hint.type ? hint.type : node.type;
    const cell = bind(type === node.type ? node : {...node,type},value,locals,hint.type);
    if (cell && ['object','dynamic'].includes(simple(type))) cell.boxedType = hint.boxedType ?? hint.type;
    return cell;
  }

  // An unsafe context does not itself require native memory. Reject memory
  // syntax before entering the block, including before initializer effects.
  // Look only at syntax; literal payloads and lexical metadata are opaque.
  const managedBlocks = new WeakSet();
  function checkManagedBlock(body,locals) {
    if (managedBlocks.has(body)) return;
    const pending = [body], seen = new Set();
    const pointer = name => typeof name === 'string' &&
      (name.includes('*') || p.expand(name,locals.owner).includes('*'));
    while (pending.length) {
      const node = pending.pop();
      if (seen.has(node) || node.kind === 'literal') continue;
      seen.add(node);
      tick();
      if (node.kind === 'fixed' || node.kind === 'pointer' || node.kind === 'stackalloc' ||
          node.kind === 'unary' && ['*','&','unsafe'].includes(node.op) ||
          pointer(node.type) || pointer(node.result) || node.typeArgs?.some(pointer) || node.types?.some(pointer) ||
          ['cast','new','default','typeof','sizeof','type'].includes(node.kind) && pointer(node.name))
        throw new Error('Unsafe memory access is unavailable');
      for (const key of Object.keys(node)) {
        if (key === 'lexical' || key === 'location' || key === 'callerLocation') continue;
        const child = node[key];
        if (child && typeof child === 'object') pending.push(child);
      }
    }
    managedBlocks.add(body);
  }

  // Straight-line bodies cannot suspend or transfer control. Check their
  // shape once per loop, then skip the generator protocol for each statement.
  // Keep the normal diagnostic wrappers when source locations are enabled.
  function simpleBody(body) {
    if (p.diagnostics) return false;
    return body.kind === 'block' ? body.items.every(simpleItem) : simpleItem(body);
  }
  function simpleItem(node) {
    return node.kind === 'expr' || node.kind === 'var' || node.kind === 'empty';
  }
  function executeItem(node,locals) {
    if (node.kind === 'expr') evaluate(node.expr,locals,undefined,{discard:true});
    else if (node.kind === 'var') variable(node,locals);
  }
  function executeBody(body,locals) {
    tick();
    if (body.kind !== 'block') return executeItem(body,locals);
    const inner = scope(locals);
    for (let i = 0; i < body.items.length; i++) {
      tick();
      executeItem(body.items[i],inner);
    }
  }

  function* loop(node, locals) {
    if (node.init) yield* execute(node.init,locals);
    const direct = simpleBody(node.body);
    if (direct && !p.hasExtensionOperators && runIntLoop(node,locals,tick)) return;
    let first = node.kind === 'do';
    for (;;) {
      const iteration = scope(locals);
      if (!first && node.test && !condition(node.test,iteration)) break;
      first = false;
      const result = direct ? executeBody(node.body,iteration) : yield* execute(node.body,iteration);
      if (result?.label && result.label !== node.label) return result;
      if (result?.flow === 'break') break;
      if (result && result.flow !== 'continue') return result;
      if (node.update) for (const expr of node.update) evaluate(expr,iteration,undefined,{discard:true});
    }
  }

  function* enumerated(source, cursor) {
    // Use the member boundary for both script enumerators and List<T> views.
    // Never consult a host object's JS iteration protocol.
    const iterator = member(source,'GetEnumerator').get()();
    let fatal;
    try {
      while (member(iterator,'MoveNext').get()()) {
        const current = member(iterator,'Current');
        const value = current.get();
        if (cursor) cursor.boxedType = current.boxedType ?? current.type;
        yield value;
      }
    } catch (error) {
      fatal = search(error);
      throw error;
    } finally {
      try { if (iterator != null) disposeResource(iterator,true); }
      finally { if (fatal) throw fatal; }
    }
  }

  function* iterable(source, cursor, rank = source?.[Symbol.for('csharp.dimensions')]?.length ?? 1) {
    if (cursor && typedEnumerables.has(source)) {
      const box = {};
      for (const item of iterate(typedEnumerables.get(source)(box),tick)) {
        cursor.boxedType = box.type;
        yield item;
      }
    } else if (cursor && listStates.has(source)) {
      yield* enumerated(source,cursor);
    } else if (isDeferred(source) || listStates.has(source)) {
      yield* iterate(source,tick);
    } else if (source instanceof Map) {
      yield* Map.prototype.entries.call(source);
    } else if (source instanceof Set) {
      yield* Set.prototype.values.call(source);
    } else if (Array.isArray(source) || typeof source === 'string'
        || (ArrayBuffer.isView(source) && !(source instanceof DataView))) {
      for (let i = 0; i < source.length; i++) {
        tick();
        if (!Object.hasOwn(source,i)) throw new RangeError('Missing array element');
        if (rank > 1) yield* iterable(source[i],cursor,rank - 1);
        else {
          // Box identities belong to individual slots, even for equal JS
          // values. Read each slot at enumeration time, including in matrices.
          if (cursor && Array.isArray(source)) cursor.boxedType = boxedAt(source,i);
          yield source[i];
        }
      }
    } else {
      yield* enumerated(source,cursor);
    }
  }

  function* iterationScopes(node, source, locals, hint) {
    const inline = p.inlineAccess(source);
    const access = inline ?? spanAccess(source,hint.type);
    const element = inline?.element ?? itemType(access?.type ?? hint.type) ?? (typeof source === 'string' ? 'char' :
      itemType(source?.[Symbol.for('csharp.arrayType')]));
    if (node.type === 'var' && !node.names && element) node = {...node,type:element};
    if (access) {
      if (inline && node.modifier === 'ref' && !hint.receiverRef?.set && !node.source.receiver)
        throw new TypeError('Expected writable inline array storage');
      if (node.modifier && canonical(node.type) !== canonical(element))
        throw new TypeError('Incompatible reference type');
      // Fetch each cell when reached. An earlier iteration may have written a
      // later element. Only ref iterations alias the original storage.
      for (let i=0;i<access.length;i++) {
        tick();
        const iteration = scope(locals);
        const slot = access.at(i);
        if (node.modifier) alias(node,slot,iteration);
        else {
          const cell = bind(node,slot.get(),iteration,element);
          if (cell) {
            if (['object','dynamic'].includes(simple(node.type))) cell.boxedType = slot.boxedType ?? element;
            delete cell.set;
          }
        }
        yield iteration;
      }
      return;
    }
    if (node.modifier && (!Array.isArray(source) || listStates.has(source) || source[Symbol.for('csharp.dimensions')]))
      throw new TypeError('Expected single-dimensional array for reference iteration');
    const cursor = !node.names && ['object','dynamic','var'].includes(simple(node.type)) ? {} : undefined;
    for (let value of node.modifier ? Array.prototype.keys.call(source) : iterable(source,cursor)) {
      const iteration = scope(locals);
      if (source instanceof Map && !node.names) value = {Key:value[0],Value:value[1]};
      if (node.modifier) alias(node,member(source,value,{index:true}),iteration);
      else {
        const cell = bind(node,value,iteration,element);
        if (cursor) cell.boxedType = cursor.boxedType ?? element;
      }
      yield iteration;
    }
  }

  function* foreach(node, locals) {
    if (node.awaited) throw new Error('Async enumeration is unavailable');
    const hint = {receiverNode:node.source};
    const source = evaluate(node.source,locals,undefined,hint);
    const direct = simpleBody(node.body);
    // JS for-of preserves the body's exception when iterator.return throws.
    // C# runs filters first and lets a failing Dispose replace that exception.
    const iterations = iterationScopes(node,source,locals,hint);
    let fatal;
    try {
      for (let step=iterations.next();!step.done;step=iterations.next()) {
        const result = direct ? executeBody(node.body,step.value) : yield* execute(node.body,step.value);
        if (result?.label && result.label !== node.label) return result;
        if (result?.flow === 'break') break;
        if (result && result.flow !== 'continue') return result;
      }
    } catch (error) {
      fatal = search(error);
      throw error;
    } finally {
      try { iterations.return(); }
      finally { if (fatal) throw fatal; }
    }
  }

  // Only top-level statements belong to the common switch block. A nested
  // braced block keeps its own labels and declarations. Cache syntax only.
  const switchPlans = new WeakMap();
  function switchPlan(node) {
    if (switchPlans.has(node)) return switchPlans.get(node);
    const functions = [], variables = [], labels = new Map();
    for (const {body} of node.sections) {
      for (const [index,item] of body.items.entries()) {
        if (item.kind === 'function') functions.push(item);
        for (let label = item; label.kind === 'label'; label = label.body) {
          if (labels.has(label.name)) throw new Error('Duplicate label ' + label.name);
          labels.set(label.name,{body,index});
        }
        if (node.sections.length < 2) continue;
        const items = item.kind === 'declarations' ? item.items : [item];
        for (const entry of items) {
          if (entry.kind !== 'var' || entry.modifier || entry.constant) continue;
          if (!entry.names) variables.push(entry);
          else for (const part of entry.names) {
            if (part.name !== '_' && !part.name.startsWith('$')) variables.push(part);
          }
        }
      }
    }
    const plan = {functions,variables,labels};
    switchPlans.set(node,plan);
    return plan;
  }

  function switchScope({functions,variables},locals) {
    if (!functions.length && !variables.length) return locals;
    const frame = scope(locals);
    // A later section can assign a local without executing its declaration.
    // Reserve its location only. bind() publishes the initialized cell when
    // the declaring section runs, preserving values across named jumps.
    for (const item of variables) {
      tick();
      const type = item.type === 'var' && item.init ? p.staticHint(item.init,frame)?.type ?? item.type : item.type;
      frame.bindings.set(item.name,cell(undefined,type,p.convert));
    }
    for (const item of functions) {
      tick();
      localFunction(item,frame);
    }
    return frame;
  }

  function* switchSections(node, locals, value, hint, run = execute, asyncGuard) {
    const plan = switchPlan(node);
    locals = switchScope(plan,locals);
    let jump, destination;
    for (;;) {
      let selected, fallback;
      if (destination) {
        const {body,index} = destination;
        // A named jump enters at the target statement, even if the section
        // has a guard. Account for the work of copying a long suffix.
        if (index) for (let i=index;i<body.items.length;i++) tick();
        selected = {body:index ? {...body,items:body.items.slice(index)} : body,frame:scope(locals)};
        destination = undefined;
      }
      search: for (const section of node.sections) {
        if (selected) break;
        for (const label of section.labels) {
          tick();
          if (label.fallback) {
            if (!jump || jump.fallback) fallback = section;
            continue;
          }
          // A goto names an unguarded constant label. It never re-runs
          // property patterns or guards, even if they precede the target.
          if (jump && (jump.fallback || label.guard || label.pattern.kind !== 'constant')) continue;
          const frame = scope(locals);
          const sourceType = jump ? jump.type : hint.boxedType ?? hint.type;
          if (!match(label.pattern,value,frame,sourceType,hint.type)) continue;
          if (label.guard && !(asyncGuard ? yield* asyncGuard(label.guard,frame) : condition(label.guard,frame))) continue;
          selected = {body:section.body,frame};
          break search;
        }
      }
      if (!selected && !fallback) {
        if (jump) throw new Error('Missing switch jump target');
        return;
      }
      const frame = selected?.frame ?? scope(locals);
      if (plan.variables.length) frame.switchBindings = locals.bindings;
      const result = yield* run(selected?.body ?? fallback.body,frame);
      if (result?.label && result.label !== node.label) return result;
      if (result?.flow === 'break') return;
      if (result?.flow !== 'goto') return result;
      if (result.name) {
        destination = plan.labels.get(result.name);
        if (!destination) return result;
        continue;
      }
      jump = result;
      value = result.value;
      // A goto constant can use a narrower numeric type than the switch.
      // Object switches instead preserve the exact boxed type of the label.
      if (value != null) {
        const type = simple(hint.type);
        if (typeof value === 'string' && simple(jump.type) === 'char' && widening.get('char').has(type))
          value = value.charCodeAt(0);
        if (type === 'decimal') value = p.implicit(value,hint.type,jump.type);
      }
    }
  }

  function selectCatch(node, locals, error) {
    const owner = locals.owner ?? p.scriptType(locals.receiver);
    for (const clause of node.catches) {
      const type = clause.type && !clause.type.startsWith('global::') ? p.expand(clause.type,owner) : clause.type;
      if (type && !isType(error.value,type,undefined,owner)) continue;
      const frame = scope(locals);
      if (clause.name) declare(frame,clause.name,error.value,type);
      try {
        if (clause.guard && !condition(clause.guard,frame)) continue;
      } catch (filterError) {
        if (filterError instanceof Thrown) continue;
        throw filterError;
      }
      return {clause,frame};
    }
  }

  // C# selects a handler before unwinding finally blocks and using resources.
  // Keep the filter frame for the catch body and never retry a rejected
  // filter as the same exception travels through outer cleanup scopes.
  function search(error) {
    if (!(error instanceof Thrown)) return error;
    const first = handlers.region;
    handlers.region = undefined;
    try {
      for (let region = first; region; region = region.outer) {
        if (region.error === error) break;
        region.error = error;
        region.selected = region.select(error);
        if (region.selected) break;
      }
    } catch (fatal) { return fatal; }
    finally { handlers.region = first; }
  }

  function pushRegion(node,locals) {
    return handlers.region = {
      outer:handlers.region,
      select:p.bindEntry(error=>selectCatch(node,locals,error))
    };
  }

  // A state machine owns its exception stack. Install it only during a
  // synchronous MoveNext turn, including direct helper calls, then restore
  // the caller before any promise continuation or iterator consumer runs.
  function asyncHandlerScope() {
    const state = {caught:[]};
    function turn(iterator,method,value) {
      const previous = handlers;
      handlers = state;
      try { return iterator[method](value); }
      finally { handlers = previous; }
    }
    return {state,turn,pushRegion,search};
  }

  function* handle(node, locals) {
    let fatal;
    try {
      if (!node.catches.length) return yield* execute(node.body,locals);
      const region = pushRegion(node,locals);
      try {
        return yield* execute(node.body,locals);
      } catch (error) {
        const failure = search(error);
        if (failure || !region.selected) throw failure ?? error;
      } finally { handlers.region = region.outer; }
      const {clause,frame} = region.selected;
      handlers.caught.push(region.error);
      try { return yield* execute(clause.body,frame); }
      finally { handlers.caught.pop(); }
    } catch (error) {
      if (node.cleanup) fatal = search(error);
      throw error;
    } finally {
      if (node.cleanup) {
        try { yield* execute(node.cleanup,locals); }
        finally { if (fatal) throw fatal; }
      }
    }
  }

  function* executeNode(node, locals) {
    tick();
    switch (node.kind) {
      case 'empty': case 'function': break;
      case 'block': return yield* block(node.items,scope(locals));
      case 'label': return yield* execute(node.body,locals);
      case 'goto': {
        if (!node.expr) return {flow:'goto',name:node.name,fallback:node.fallback};
        const hint = {};
        const value = evaluate(node.expr,locals,undefined,hint);
        return {flow:'goto',value,type:hint.boxedType ?? hint.type};
      }
      case 'declarations':
        if (node.deconstruction) {
          const {outputs,commit} = prepare(node,locals);
          for (const item of outputs) yield* execute(item,locals);
          commit();
          break;
        }
        for (const item of node.items) yield* execute(item,locals);
        break;
      case 'var': case 'expr': executeItem(node,locals); break;
      case 'expressions':
        for (const item of node.items) evaluate(item,locals,undefined,{discard:true});
        break;
      case 'return': {
        if (locals.referenceResult && node.expr?.op === 'ref')
          return {reference:p.reference(node.expr.arg,locals,locals.referenceResult.readonly)};
        const hint = {};
        const value = node.expr ? evaluate(node.expr,locals,locals.result,hint) : undefined;
        return {value,type:hint.type,boxedType:hint.boxedType};
      }
      case 'if': {
        const branch = condition(node.test,locals) ? node.yes : node.no;
        return branch ? yield* execute(branch,locals) : undefined;
      }
      case 'break': case 'continue': return {flow:node.kind,label:node.label};
      case 'while': case 'do': case 'for': return yield* loop(node,scope(locals));
      case 'foreach': return yield* foreach(node,locals);
      case 'switch': {
        const hint = {};
        const value = evaluate(node.test,locals,undefined,hint);
        return yield* switchSections(node,locals,value,hint);
      }
      case 'try': return yield* handle(node,locals);
      case 'throw':
        if (node.expr) throw new Thrown(evaluate(node.expr,locals));
        if (handlers.caught.length) throw handlers.caught.at(-1);
        throw new Error('Rethrow outside catch');
      case 'using': {
        const frame = scope(locals), resources = [];
        let fatal;
        try {
          acquire(node,frame,resources);
          return yield* execute(node.body,frame);
        } catch (error) {
          if (resources.length) fatal = search(error);
          throw error;
        } finally { dispose(resources,fatal); }
      }
      case 'lock':
        if (evaluate(node.expr,locals) == null)
          throw new Thrown(makeException('ArgumentNullException',"Value cannot be null. (Parameter 'obj')",null,'obj'));
        // One synchronous interpreter invocation holds the entire call stack.
        return yield* execute(node.body,locals);
      case 'checked': case 'unchecked': {
        const inner = scope(locals);
        inner.checked = node.kind === 'checked';
        return yield* execute(node.body,inner);
      }
      case 'unsafe':
        checkManagedBlock(node.body,locals);
        return yield* execute(node.body,locals);
      case 'fixed': throw new Error('Unsupported unsafe statement');
      case 'yield': {
        if (!node.expr) return {flow:'yieldBreak'};
        const hint = {};
        const value = evaluate(node.expr,locals,locals.yields,hint);
        yield p.implicit(value,locals.yields,hint.type,false);
        break;
      }
      default: throw new Error('Unsupported statement: ' + node.kind);
    }
  }

  // Both ordinary methods and iterator methods use the same control-flow
  // engine. Only an iterator may suspend execution at a yield statement.
  function statement(node, locals) {
    const iterator = execute(node,locals);
    const step = iterator.next();
    if (!step.done) {
      iterator.return();
      throw new Error('Unexpected yield outside iterator');
    }
    return step.value;
  }

  return {statement, execute, bind, localFunction, acquire, dispose, iterable, iterationScopes,
    switchSections, registerLabels, rewind, asyncHandlerScope, prepareDeconstruction:prepare};
}
