import { locatedGenerator } from './locations.js';
import { iteratorRunner } from './iterator.js';
import { asyncElement, asyncSequence } from './async-sequence.js';
import { Thrown } from './errors.js';
import { simple, typeArguments } from './types.js';
import { preserveTask, resultBoxes, taskValue } from './tasks.js';
import { referenceArgument, scriptReference } from './references.js';
import { itemType } from './patterns.js';
import { markBox } from './boxing.js';
import { tupleFields } from './tuples.js';
import { stackElement } from './spans.js';
import { isHandler } from './interpolation-handlers.js';
import { bounded } from './operators.js';
import { asyncExceptions } from './async-exceptions.js';

// Suspendable branches and value returns need the async execution path.
// Ordinary subtrees still use the synchronous evaluator and its checks.
const suspends = new WeakMap();
const yielded = Symbol('yield return');
const endIterator = Symbol('dispose async iterator');
const hostFailure = error => error !== endIterator && !(error instanceof Thrown);
function asynchronous(node) {
  if (!node || typeof node !== 'object') return false;
  const cached = suspends.get(node);
  if (cached !== undefined) return cached;
  const nested = node.kind === 'lambda' || node.kind === 'function' || node.kind === 'literal';
  const result = !nested && (node.cooperative || node.awaited || node.kind === 'yield' ||
    node.kind === 'return' && !!node.expr || node.op === 'await' || Object.values(node).some(asynchronous));
  suspends.set(node,result);
  return result;
}

const literal = (value,numericType,constant = false) => ({kind:'literal',value,numericType,constant});
const taskResult = name => /^(?:System\.Threading\.Tasks\.)?(?:Value)?Task<(.+)>$/.exec(name)?.[1];
const boxes = type => ['object','dynamic'].includes(simple(type));

// A host promise or custom awaiter may never complete. One listener per
// lifetime releases all outstanding waits when the host disposes an entry.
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

export function asyncBody(p, body, locals, {enumerating=false,releaseToken,context} = {}) {
  if (body.iterator && !enumerating) {
    return asyncSequence(p,locals,(frame,release)=>asyncBody(p,body,frame,{enumerating:true,releaseToken:release}));
  }
  const execute = p.diagnostics ? locatedGenerator(executeNode) : executeNode;
  const expression = p.diagnostics ? locatedGenerator(expressionNode) : expressionNode;
  const {evaluate,statement,scope,tick,capture} = p;
  // A continuation resumes after the invoking entry has left the stack.
  // Keep the original lifetime across all awaits, including cooperative IO.
  const signal = p.entrySignal?.() ?? p.signal;
  const handlers = asyncExceptions(p,execute,asynchronous,hostFailure);

  function* condition(node,frame) {
    return p.condition(yield* expression(node,frame),frame);
  }

  function fieldOf(target,name) {
    let owner = p.scriptType(target);
    while (owner) {
      tick();
      const field = owner.fields.find(item=>item.name === name);
      if (field) return field;
      owner = owner.base && p.lookupType(owner.base,owner);
    }
  }

  function checkField(target,name) {
    const field = fieldOf(target,name);
    if (field?.refReturn) throw new TypeError('Cannot preserve a ref return across await');
    if (field?.property) throw new TypeError('Expected a field, not a property');
  }

  // Capture storage before evaluating subsequent arguments. Location reads
  // happen inside the callee, so an awaited mutation of that storage is visible.
  function* location(arg,frame,later) {
    const readonly = arg.modifier === 'in';
    if (arg.modifier === 'out' && arg.name === '_') return {type:arg.type,get:()=>null,set:()=>{}};
    if (arg.kind === 'out') return p.declare(frame,arg.name,null,arg.type);
    if (arg.kind === 'call') {
      if (later) throw new TypeError('Cannot preserve a ref return across await');
      const result = {requestReference:true,readonly};
      yield* expression(arg,frame,undefined,result);
      if (!result.reference) throw new TypeError('Expected a ref return');
      return result.reference;
    }
    if (arg.kind === 'name') {
      let owner = frame;
      while (owner && !owner.bindings.has(arg.name)) owner = owner.parent;
      if (!owner && later) checkField(frame.receiver,arg.name);
      const ref = p.reference(arg,frame,readonly);
      if (ref.fork) throw new TypeError('Cannot preserve a ref local across await');
      if (later && (['Span','ReadOnlySpan'].includes(simple(ref.type)) ||
        ref.type && p.lookupType(ref.type,frame.owner)?.modifiers?.includes('ref')))
        throw new TypeError('Cannot preserve a ref struct across await');
      return ref;
    }
    if (arg.kind !== 'index' && arg.kind !== 'member' || arg.optional)
      throw new TypeError('Expected a referenceable location');
    const hint = {};
    const target = yield* expression(arg.target,frame,undefined,hint);
    if (arg.kind === 'member') {
      if (later) checkField(target,arg.name);
      return p.member(target,arg.name,{receiverType:hint.type,owner:frame.owner});
    }
    if (later && !Array.isArray(target)) throw new TypeError('Cannot preserve an indexer reference across await');
    const args = [];
    for (const index of arg.args) {
      const key = {};
      const value = yield* expression(index,frame,undefined,key);
      args.push({...literal(value,key.type),boxedType:key.boxedType,argName:index.argName,callerText:index.callerText});
    }
    return p.indexReference({...arg,args},frame,target,{receiverType:hint.type,owner:frame.owner});
  }

  function argumentPlans(fn,nodes,frame,invocation,delegateType) {
    if (!fn || !nodes?.length) return;
    const handler = p.handlerArguments?.(fn,nodes,frame,invocation?.types);
    const targets = p.argumentTargets?.(fn,nodes,frame,invocation?.types,delegateType);
    const collection = p.collectionParameters?.get(fn)?.();
    if (handler || targets || collection) return {handler,targets,collection};
  }

  function unavailableReference() {
    throw new TypeError('Cannot access a reference during argument inference');
  }

  function* argumentsFor(nodes,frame,invocation,plans) {
    const args = [], hints = [], references = [];
    Object.defineProperty(args,Symbol.for('csharp.hints'),{value:hints});
    const lastAwait = nodes.findLastIndex(asynchronous);
    for (const [i,arg] of nodes.entries()) {
      const hint = {modifier:arg.modifier,typeOwner:frame.owner ?? p.scriptType(frame.receiver)};
      if (arg.modifier) {
        const ref = yield* location(arg,frame,i < lastAwait);
        if (ref.property || !ref.set && arg.modifier !== 'in') throw new TypeError('Expected writable argument');
        hint.type = ref.type;
        references.push({i,ref,modifier:arg.modifier});
        // A later target-typed argument can depend on this ref overload.
        // Only expose its signature to the probe, never the live location.
        args.push(plans && referenceArgument(ref.type ?? 'var',arg.modifier,
          unavailableReference,unavailableReference));
      } else {
        // The compiler can bind an omitted "in" to storage too. Retain the
        // ordinary value independently for overloads that take it by value.
        if (i < lastAwait && ['name','member','index'].includes(arg.kind)) hint.receiverNode = arg;
        const target = plans?.handler?.(i,args);
        if (target) hint.handlerExtra = target.extra;
        const expected = target?.type ?? plans?.targets?.(i,args);
        const value = yield* expression(arg,frame,expected,hint);
        args.push(plans?.collection?.length === nodes.length ? p.collectionArgument(plans.collection,i,arg,value,hint) : value);
        if (hint.receiverRef?.type && !hint.receiverRef.fork &&
            !(arg.kind === 'name' && fieldOf(frame.receiver,arg.name)?.refReturn))
          references.push({i,ref:hint.receiverRef,modifier:'in',implicit:true});
        delete hint.receiverNode;
        delete hint.receiverRef;
        if (asynchronous(arg)) hint.constant = false;
      }
      if (arg.callerText !== undefined) hint.callerText = arg.callerText;
      hints.push(hint);
    }
    // Expose live arguments only when no suspension remains before the call.
    for (const {i,ref,modifier,implicit} of references) {
      const write = modifier === 'in' ? ()=>{ throw new TypeError('Read-only argument'); } : ref.set;
      const location = scriptReference(p,ref.type ?? 'var',modifier,ref.get,write,ref);
      if (implicit) hints[i].location = location;
      else args[i] = location;
    }
    if (invocation?.callerLocation) {
      const receiverText = invocation.callee?.target?.callerText;
      Object.defineProperty(args,Symbol.for('csharp.caller'),{value:{...invocation.callerLocation,receiverText}});
    }
    return {args,hints,names:nodes.map(arg=>arg.argName)};
  }

  function* awaitValue(value,context = {}) {
    if (value instanceof Promise) {
      const result = taskValue(yield value);
      context.boxedType = resultBoxes.get(value);
      return result;
    }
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
    return p.call(p.member(awaiter,'GetResult',{call:true}).get(),[],[],context);
  }

  function* expressionNode(node, frame, type, context = {}) {
    if (!asynchronous(node)) return evaluate(node,frame,type,context);
    tick();
    // A direct await needs neither an AST snapshot nor a generator for a
    // synchronous operand. Still yield to drive() for cancellation and limits.
    if (node.kind === 'unary' && node.op === 'await') {
      const hint = {};
      const task = asynchronous(node.arg)
        ? yield* expression(node.arg,frame,undefined,hint)
        : evaluate(node.arg,frame,undefined,hint);
      context.constant = false;
      context.type = taskResult(hint.type);
      return yield* awaitValue(task,context);
    }
    const run = child => expression(child,frame);
    const reduced = {...node};
    // Keep the C# type even when the value fits in a narrower JS number.
    // A snapshot need not represent a constant expression.
    function* snapshot(child,expected,hint = {}) {
      const value = yield* expression(child,frame,expected,hint);
      const result = literal(value,hint.type,!!hint.constant && !asynchronous(child));
      result.boxedType = hint.boxedType;
      // Rebuilt arguments and extension receivers still describe the
      // original C# expression, not its value after the suspension.
      if (child.callerText !== undefined) result.callerText = child.callerText;
      return result;
    }
    function* sequence(nodes) {
      const result = [];
      for (const arg of nodes) {
        if (arg.modifier) throw new Error('By-reference argument across await');
        if (arg.kind === 'lambda') result.push(arg);
        else result.push({...yield* snapshot(arg),argName:arg.argName});
      }
      return result;
    }
    switch (node.kind) {
      case 'unary':
        if (node.op === 'checked' || node.op === 'unchecked') {
          const inner = scope(frame);
          inner.checked = node.op === 'checked';
          return yield* expression(node.arg,inner,type,context);
        }
        reduced.arg = yield* snapshot(node.arg,type);
        break;
      case 'is': {
        const operand = yield* snapshot(node.arg);
        context.type = 'bool';
        return p.match(node.pattern,operand.value,frame,operand.boxedType ?? operand.numericType,operand.numericType);
      }
      case 'cast':
        reduced.arg = yield* snapshot(node.arg,node.name);
        break;
      case 'binary': {
        if (node.op === '&&' || node.op === '||') {
          // A user-defined true/false operator can have side effects. Keep
          // its decision across the suspension instead of replaying the LHS.
          const leftHint = {};
          const a = yield* expression(node.left,frame,undefined,leftHint);
          const first = p.logicalStart(node.op,a,leftHint,frame);
          let result = first;
          if (!first.done) {
            const rightHint = {};
            const b = yield* expression(node.right,frame,undefined,rightHint);
            result = p.logicalEnd(node.op,first,b,rightHint,frame);
          }
          context.type = result.type;
          context.constant = false;
          return result.value;
        }
        reduced.left = yield* snapshot(node.left);
        const left = reduced.left.value;
        if (node.op === '??' && left != null) {
          context.type = reduced.left.numericType;
          context.boxedType = reduced.left.boxedType;
          return p.coalesce(node,frame,reduced.left.numericType,context,left,true);
        }
        if (node.op === '??') {
          const value = yield* expression(node.right,frame,type,context);
          return p.coalesce(node,frame,reduced.left.numericType,context,value,false,context.type);
        }
        reduced.right = yield* snapshot(node.right);
        break;
      }
      case 'conditional': {
        const yes = yield* condition(node.test,frame);
        const {arm,target,finish} = p.conditional(node,yes,frame,type);
        return finish(yield* expression(arm,frame,target,context),context);
      }
      case 'range':
        if (node.left) reduced.left = yield* snapshot(node.left);
        if (node.right) reduced.right = yield* snapshot(node.right);
        break;
      case 'assign': {
        if (node.left.kind === 'tuple') {
          reduced.right = yield* snapshot(node.right);
          break;
        }
        const left = node.left;
        let ref,conditional;
        function finish(value) {
          return conditional ? p.finishAccess(context,node,value) : value;
        }
        if (left.kind === 'member' || left.kind === 'index') {
          // Resolve the receiver once. An earlier ?. can skip the whole
          // assignment, including awaits in the indexes and right operand.
          const hint = {chain:true};
          const receiver = asynchronous(left.target)
            ? yield* snapshot(left.target,undefined,hint) : left.target;
          const info = p.receiver(receiver,frame);
          const {target,context:access} = info;
          conditional = left.optional || hint.conditionalAccess || info.conditional;
          if (target === p.skipped || left.optional && target == null) {
            context.type = p.accessType(info.type,left,access.owner);
            return finish(null);
          }
          if (left.kind === 'index') {
            const index = left.args.some(asynchronous) ? {...left,args:yield* sequence(left.args)} : left;
            ref = p.indexReference(index,frame,target,access);
          } else ref = p.member(target,left.name,{...access,types:left.typeArgs});
        } else ref = p.reference(left,frame,false,node.op==='=');
        if (ref.event && (node.op === '+=' || node.op === '-='))
          return ref.event(node.op,yield* run(node.right));
        if (!ref.set) throw new Error('Invalid assignment');
        let value;
        if (node.op !== '=') value = ref.get();
        if (node.op === '??=' && value != null) {
          context.type = ref.type;
          context.boxedType = ref.boxedType;
          return finish(p.coalesce(node,frame,ref.type,context,value,true));
        }
        const rhs = yield* snapshot(node.right,ref.type);
        context.type = ref.type;
        if (node.op === '=' || node.op === '??=') {
          const result = p.assignValue(ref,rhs.value,{type:rhs.numericType,boxedType:rhs.boxedType},context);
          return finish(node.op==='??=' ? p.coalesce(node,frame,ref.type,context,result,false,rhs.numericType) : result);
        }
        value = evaluate({kind:'binary',op:node.op.slice(0,-1),
          left:literal(value,ref.type),right:rhs},frame);
        ref.set(value);
        return finish(value);
      }
      case 'throw': throw new Thrown(yield* run(node.expr));
      case 'member': case 'index': {
        const receiver = {chain:true};
        reduced.target = yield* snapshot(node.target,undefined,receiver);
        const target = reduced.target.value;
        if (node.args && target !== p.skipped && !(node.optional && target == null))
          reduced.args = yield* sequence(node.args);
        const result = evaluate(reduced,frame,type,context);
        // A literal snapshot keeps the value and type, but cannot carry
        // an earlier ?. through a subsequent non-optional access itself.
        if (!receiver.conditionalAccess || node.optional) return result;
        const owner = frame.owner ?? p.scriptType(frame.receiver);
        if (context.invocation) context.result ??= p.accessType(receiver.type,node,owner,context.invocation,
          target===p.skipped || target==null ? frame : undefined);
        else context.type ??= p.accessType(receiver.type,node,owner);
        return p.finishAccess(context,node,result);
      }
      case 'call': {
        if (p.omitCall?.(node,frame)) return;
        const callee = {chain:true,call:true,invocation:node};
        const fn = yield* expression(node.callee,frame,undefined,callee);
        if (fn === p.skipped) {
          context.type = callee.result ?? p.accessType(callee.type,{name:'Invoke'},frame.owner,node);
          return p.finishAccess(context,node,context.chain && !node.parenthesized ? p.skipped : null);
        }
        if (typeof fn !== 'function') throw new TypeError('Expected callable');
        const plans = argumentPlans(fn,node.args,frame,node,callee.type);
        const {args,hints,names} = yield* argumentsFor(node.args,frame,node,plans);
        context.type = typeof callee.result === 'function' ? callee.result(hints,node.types) : callee.result;
        context.types = node.types;
        if (callee.type) {
          context.delegateType = callee.type;
          context.delegateOwner = callee.typeOwner ?? frame.owner;
        }
        context.cooperative = node.cooperative;
        let result = p.call(fn,args,names,context);
        if (node.cooperative && p.suspended(result)) result = taskValue(yield result);
        return callee.conditionalAccess ? p.finishAccess(context,node,result) : result;
      }
      case 'new': case 'with': {
        let constructed;
        if (node.arg) reduced.arg = yield* snapshot(node.arg);
        if (node.kind === 'with') context.type = reduced.arg.numericType;
        const plans = argumentPlans(node.name || type,node.args,frame,node);
        if (plans || node.args?.some(arg=>arg.modifier)) {
          const {args,names} = yield* argumentsFor(node.args,frame,node,plans);
          context.type = node.name || type;
          constructed = p.construct(context.type,args,frame,names);
          if (!asynchronous(node.init)) return p.initialize(constructed,node.init,frame);
        } else if (node.args) reduced.args = yield* sequence(node.args);
        if (node.sizes) reduced.sizes = yield* sequence(node.sizes);
        if (!asynchronous(node.init)) break;
        if (node.anonymous) {
          // Build all projection metadata together after evaluating members
          // in source order. No partially constructed object is observable.
          reduced.init = [];
          for (const item of node.init) {
            const member = item.kind === 'assign' ? item.right : item;
            const value = yield* snapshot(member);
            reduced.init.push(item.kind === 'assign' ? {...item,right:value} : {...value,name:item.name});
          }
          break;
        }
        if (node.sizes) {
          const element = itemType(node.name);
          function* elements(items) {
            const result = [];
            for (const item of items) {
              if (item.kind === 'array' && item.initializer) result.push({...item,items:yield* elements(item.items)});
              else result.push(yield* snapshot(item,element));
            }
            return result;
          }
          reduced.init = yield* elements(node.init);
          break;
        }
        const value = constructed ?? evaluate({...reduced,init:[]},frame,type,context);
        function* populate(receiver,items) {
          for (const item of items) {
            if (!asynchronous(item)) {
              p.initialize(receiver(),[item],frame);
              continue;
            }
            tick();
            if (item.kind !== 'assign') {
              const add = p.member(receiver(),'Add',{call:true}).get();
              const nodes = item.kind === 'array' && item.initializer ? item.items : [item];
              const {args,names} = yield* argumentsFor(nodes,frame,undefined,argumentPlans(add,nodes,frame));
              p.call(add,args,names,{});
              continue;
            }
            const left = item.left.args ? {...item.left,args:yield* sequence(item.left.args)} : item.left;
            const location = () => left.kind === 'index'
              ? p.indexReference(left,frame,receiver(),{initializer:true}) : p.member(receiver(),left.name,{initializer:true});
            if (item.right.kind === 'array' && item.right.initializer) {
              // Braces mutate the existing object. Its getter is evaluated
              // for each write, while index arguments are evaluated once.
              yield* populate(()=>location().get(),item.right.items);
              continue;
            }
            const ref = location();
            const rhs = yield* snapshot(item.right,ref.type);
            p.assignValue(ref,rhs.value,{type:rhs.numericType,boxedType:rhs.boxedType});
          }
        }
        yield* populate(()=>value,node.init);
        return value;
      }
      case 'stackalloc': {
        // Reject unsafe destinations before evaluating even an awaited size.
        const element = stackElement(node,type);
        reduced.sizes = yield* sequence(node.sizes);
        if (node.init) {
          reduced.init = [];
          for (const item of node.init) reduced.init.push(yield* snapshot(item,element));
        }
        break;
      }
      case 'array': {
        if (node.queryRow) {
          reduced.items = yield* sequence(node.items);
          break;
        }
        const collection = p.collectionTarget(type,frame.owner);
        if (!type) context.collectionLiteral = true;
        const builder = !collection && !node.constructorArgs && p.collectionBuilder(type,frame.owner);
        const element = builder?.element ?? itemType(collection ?? type);
        const values = [];
        let target, add;
        if (node.constructorArgs) {
          if (!type || type === 'var') throw new TypeError('Missing collection target type');
          const plans = argumentPlans(type,node.constructorArgs,frame,node);
          const {args,names} = yield* argumentsFor(node.constructorArgs,frame,node,plans);
          target = p.construct(type,args,frame,names);
          add = p.member(target,'Add',{call:true}).get();
        }
        // Consume a spread before evaluating subsequent elements. Only its
        // operand may suspend; enumeration and struct copies use the same
        // implementation as a synchronous collection expression.
        for (let item of node.items) {
          if (asynchronous(item)) item = item.kind === 'unary' && item.op === '..'
            ? {...item,arg:yield* snapshot(item.arg)} : yield* snapshot(item,element);
          for (const [value,hint] of p.elements([item],frame,element)) {
            if (target) {
              const args = [value];
              Object.defineProperty(args,Symbol.for('csharp.hints'),{value:[hint]});
              p.call(add,args,[],{});
            } else {
              values.push(value);
              if (boxes(element)) markBox(values,values.length-1,hint.boxedType ?? hint.type);
            }
          }
        }
        context.type = collection ?? type;
        if (target) return target;
        if (builder) return builder.build(values);
        if (type?.endsWith('[]')) Object.defineProperty(values,Symbol.for('csharp.arrayType'),{value:type});
        if (collection && ['List','HashSet','SortedSet','ImmutableArray'].includes(simple(collection)))
          return p.construct(collection,[values],frame);
        return values;
      }
      case 'tuple': {
        const fields = tupleFields(type);
        reduced.items = [];
        for (const [index,item] of node.items.entries()) {
          const argName = item.argName ?? (['name','member'].includes(item.kind) ? item.name : undefined);
          reduced.items.push({...yield* snapshot(item,fields?.[index]?.type),argName});
        }
        break;
      }
      case 'switch': {
        const hint = {};
        const value = yield* expression(node.arg,frame,undefined,hint);
        for (const arm of node.arms) {
          const inner = scope(frame);
          if (p.match(arm.pattern,value,inner,hint.boxedType ?? hint.type,hint.type) && (!arm.guard || (yield* condition(arm.guard,inner))))
            return yield* expression(arm.expr,inner,type,context);
        }
        throw new Thrown({Message:'No matching switch arm',Name:'SwitchExpressionException'});
      }
      case 'interpolate': {
        // Format left-to-right while the current host value is still live.
        // A later await can change the same wrapper. Custom handlers instead
        // receive the original arguments through their own AppendFormatted.
        if (node.utf8 || !type || !isHandler(p.lookupType(type,frame.owner ?? p.scriptType(frame.receiver)))) {
          let text = '';
          for (const part of node.parts) {
            tick();
            if (typeof part === 'string') text = bounded(text + part);
            else {
              const info = {};
              const input = yield* expression(part.expr,frame,undefined,info);
              text = bounded(text + p.formatHole(part,frame,input,info));
            }
          }
          return node.utf8 ? Array.from(new TextEncoder().encode(text),b=>{tick(); return b;}) : text;
        }
        reduced.parts = [];
        for (const part of node.parts)
          reduced.parts.push(typeof part === 'string' ? part : {...part,expr:yield* snapshot(part.expr)});
        break;
      }
      default: throw new Error('Unsupported await in ' + node.kind);
    }
    return evaluate(reduced,frame,type,context);
  }

  function* acquire(node,frame,resources) {
    for (const item of node.resource.items ?? [node.resource]) {
      const hint = {};
      let value = yield* expression(item.expr ?? item.init,frame,item.type,hint);
      const type = !item.type || item.type === 'var' ? hint.type ?? item.type : item.type;
      if (item.kind === 'var') {
        const cell = p.bind({...item,type},value,frame,hint.type);
        delete cell.set;
        value = cell.get();
      } else value = p.copyValue(value,hint.type);
      if (node.awaited || value != null)
        resources.push({value,type,owner:frame.owner,caller:frame.declaring,restore:node.awaited && handlers.suspendSearch()});
    }
  }

  function disposalContract(type,owner) {
    const name = simple(p.expand(type,owner));
    return name==='IAsyncDisposable' || name==='IAsyncEnumerator';
  }

  function disposalPattern(cls,caller) {
    let local = false;
    for (let scope=caller;scope;scope=scope.enclosing) if (scope===cls) local = true;
    return p.methodsFor(cls,'DisposeAsync',false)?.some(method=>
      !method.generic?.length &&
      (local || cls.kind==='interface' || method.modifiers.includes('public') || method.modifiers.includes('internal')) &&
      method.parameters.every(param=>param.init || param.modifier==='params'));
  }

  function* disposeAsync(value,type,optional = false,owner,caller) {
    tick();
    // Concrete resources use the accessible disposal pattern first. A
    // receiver typed as the interface dispatches its explicit implementation.
    const explicit = p.explicitDisposer(value,true);
    const script = p.scriptType(value);
    const declared = script && type && p.lookupType(type,owner);
    const viaInterface = script && !declared && type && disposalContract(type,owner);
    let declaring;
    if (script && (viaInterface || explicit)) {
      // An interface call starts at the declaration that introduced the
      // contract. A derived 'new' method does not reimplement that slot.
      if (viaInterface && explicit) return yield* awaitValue(explicit());
      let cls = declared || script;
      for (let depth=0; cls && depth<64; depth++) {
        tick();
        const applicable = viaInterface ? cls.bases.some(base=>disposalContract(base,cls)) : disposalPattern(cls,caller);
        if (applicable) {
          declaring = cls;
          break;
        }
        cls = cls.base && p.lookupType(cls.base,cls.baseLexical ?? cls);
      }
      if (!declaring && explicit) return yield* awaitValue(explicit());
    }
    const dispose = p.member(value,'DisposeAsync',{receiverType:type,owner,declaring,call:true,optional:optional || !!explicit})?.get() ?? explicit;
    if (dispose) yield* awaitValue(dispose());
  }

  // Consecutive declarations are nested try/finally scopes in C#. Even if
  // the innermost cleanup fails, the remaining resources must be released.
  function* release(resources,pending) {
    let failure = pending;
    while (resources.length) {
      const {value,type,owner,caller,restore} = resources.pop();
      if (restore) restore();
      else if (failure) {
        try { handlers.search(failure.error); }
        catch (error) { failure = {error}; }
      }
      try {
        if (value == null) continue;
        if (restore) yield* disposeAsync(value,type,false,owner,caller);
        else p.dispose([value]);
      } catch (error) {
        // A later script exception supersedes an earlier script exception,
        // but must never turn a host or interpreter failure into a catchable one.
        if (!failure || !hostFailure(failure.error)) failure = {error};
      }
    }
    if (failure !== pending) throw failure.error;
  }

  function* block(items, frame) {
    const resources = [], labels = new Map();
    let pending;
    items.forEach((item,index) => {
      if (item.kind === 'function') p.localFunction(item,frame);
        if (item.kind === 'label') p.registerLabels(labels,item,index);
    });
    try {
      for (let i=0; i<items.length; i++) {
        const item = items[i];
        if (item.kind === 'label') {
          const label = labels.get(item.name);
          label.bindings = frame.bindings.size;
          label.resources = resources.length;
        }
        if (item.kind === 'using' && !item.body) yield* acquire(item,frame,resources);
        else {
          const result = yield* execute(item,frame);
          if (result?.flow === 'goto' && labels.has(result.name)) {
            const label = labels.get(result.name);
            const leaving = p.rewind(label,i,frame,resources);
            if (leaving) yield* release(leaving);
            i = label.index - 1;
          } else if (result) return result;
        }
      }
    } catch (error) {
      pending = {error};
      throw error;
    } finally {
      if (resources.length) yield* release(resources,pending);
    }
  }

  function* executeNode(node,frame) {
    if (!asynchronous(node)) return statement(node,frame);
    tick();
    const run = child => expression(child,frame);
    switch (node.kind) {
      case 'block': return yield* block(node.items,scope(frame));
      case 'label': return yield* execute(node.body,frame);
      case 'declarations': {
        if (!node.deconstruction) return yield* block(node.items,frame);
        const {outputs,commit} = p.prepareDeconstruction(node,frame);
        for (const item of outputs) yield* execute(item,frame);
        commit();
        break;
      }
      case 'var': {
        const hint = {};
        const value = yield* expression(node.init,frame,node.type,hint);
        const type = node.type === 'var' && hint.type ? hint.type : node.type;
        const cell = p.bind({...node,type},value,frame,hint.type);
        if (cell && boxes(type)) cell.boxedType = hint.boxedType ?? hint.type;
        break;
      }
      case 'expr': yield* expression(node.expr,frame,undefined,{discard:true}); break;
      case 'expressions':
        for (const item of node.items) yield* expression(item,frame,undefined,{discard:true});
        break;
      case 'return': {
        const hint = {};
        const value = yield* expression(node.expr,frame,frame.result,hint);
        // Convert and copy before unwinding the containing try/using.
        // A conversion may throw into its catch, and a finally may mutate
        // the struct's original storage before the task completes.
        return {value:p.implicit(value,frame.result,hint.type,false),type:hint.type,boxedType:hint.boxedType};
      }
      case 'yield': {
        if (!node.expr) return {flow:'stop'};
        const hint = {};
        const value = yield* expression(node.expr,frame,frame.yields,hint);
        yield {[yielded]:true,value:p.implicit(value,frame.yields,hint.type,false),
          boxedType:boxes(frame.yields) ? hint.boxedType ?? hint.type : undefined};
        break;
      }
      case 'throw': throw new Thrown(yield* run(node.expr));
      case 'if': {
        const branch = (yield* condition(node.test,frame)) ? node.yes : node.no;
        if (branch) return yield* execute(branch,frame);
        break;
      }
      case 'for': case 'while': case 'do': {
        const inner = scope(frame);
        if (node.init) yield* execute(node.init,inner);
        let first = node.kind === 'do';
        while (first || !node.test || (yield* condition(node.test,inner))) {
          first = false;
          const result = yield* execute(node.body,inner);
          if (result?.label && result.label !== node.label) return result;
          if (result?.flow === 'break') break;
          if (result && result.flow !== 'continue') return result;
          for (const update of node.update ?? []) yield* expression(update,inner,undefined,{discard:true});
        }
        break;
      }
      case 'foreach': {
        const hint = {receiverNode:node.source};
        const source = yield* expression(node.source,frame,undefined,hint);
        if (node.awaited) {
          // Bind the pattern against the source's declared type and the
          // return type of GetAsyncEnumerator. Hidden members of a derived
          // object must not replace the selected pattern during suspension.
          const owner = hint.typeOwner ?? frame.owner ?? p.scriptType(frame.receiver);
          const iteratorHint = {};
          const open = p.member(source,'GetAsyncEnumerator',{receiverType:hint.type,owner,call:true}).get();
          const it = p.call(open,[],[],iteratorHint);
          const cursor = {receiverType:iteratorHint.type,owner:iteratorHint.typeOwner ?? owner};
          const element = asyncElement(source) ??
            (simple(hint.type) === 'IAsyncEnumerable' ? typeArguments(hint.type)[0] : undefined);
          const restore = handlers.suspendSearch();
          let failed = false;
          try {
            for (;;) {
              const next = yield* awaitValue(p.member(it,'MoveNextAsync',{...cursor,call:true}).get()());
              if (typeof next !== 'boolean') throw new TypeError('Expected boolean from MoveNextAsync');
              if (!next) break;
              const inner = scope(frame);
              const current = p.member(it,'Current',cursor);
              const value = current.get();
              const declared = element ?? current.type;
              const type = node.type === 'var' && declared ? declared : node.type;
              const cell = p.bind({...node,type},value,inner,declared);
              if (cell && boxes(type)) cell.boxedType = resultBoxes.get(it) ?? current.boxedType ?? declared;
              const result = yield* execute(node.body,inner);
              if (result?.label && result.label !== node.label) return result;
              if (result?.flow === 'break') break;
              if (result && result.flow !== 'continue') return result;
            }
          } catch (error) {
            failed = hostFailure(error);
            throw error;
          } finally {
            restore();
            if (it != null) {
              try { yield* disposeAsync(it,iteratorHint.type,true,cursor.owner,frame.declaring); }
              catch (error) { if (!failed) throw error; }
            }
          }
          break;
        }
        // A synchronous enumerator still has synchronous cleanup when its
        // body awaits. Search filters before Dispose can replace the error.
        const iterations = p.iterationScopes(node,source,frame,hint);
        let fatal = false;
        try {
          for (let step=iterations.next();!step.done;step=iterations.next()) {
            const result = yield* execute(node.body,step.value);
            if (result?.label && result.label !== node.label) return result;
            if (result?.flow === 'break') break;
            if (result && result.flow !== 'continue') return result;
          }
        } catch (error) {
          fatal = hostFailure(error);
          try { handlers.search(error); }
          catch (failure) { fatal = true; throw failure; }
          throw error;
        } finally {
          try { iterations.return(); }
          catch (failure) { if (!fatal) throw failure; }
        }
        break;
      }
      case 'switch': {
        const hint = {};
          const value = yield* expression(node.test,frame,undefined,hint);
          return yield* p.switchSections(node,frame,value,hint,execute,condition);
      }
      case 'try': return yield* handlers.handle(node,frame);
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
  async function drive(iterator,dispose = false,initial) {
    const resume = capture();
    // Generator.return() can lose its pending return across a delegated
    // yield* whose finally suspends. A private unwind signal survives those
    // awaits and bypasses script catch blocks, which handle only Thrown.
    let step = initial ?? (dispose ? handlers.turn(iterator,'throw',endIterator) : handlers.turn(iterator,'next'));
    while (!step.done) {
      if (step.value?.[yielded]) return step;
      if (!(step.value instanceof Promise)) throw new TypeError('Expected task');
      let value, method = 'next';
      try { value = await suspended(step.value,signal); }
      catch (error) { value = error; method = 'throw'; }
      if (signal.aborted) throw new Error('Instance disposed');
      step = resume(() => handlers.turn(iterator,method,value));
    }
    return step;
  }
  if (body.iterator) {
    const iterator = execute(body,locals);
    const resumeIterator = iteratorRunner(p);
    let busy = false, current, hasCurrent = false;
    async function advance(dispose) {
      if (busy) throw new Thrown({Name:'NotSupportedException',Message:'Enumerator is already running.'});
      busy = true;
      try {
        const step = await resumeIterator(() => drive(iterator,dispose));
        hasCurrent = !step.done;
        if (!hasCurrent) releaseToken?.();
        current = hasCurrent ? step.value.value : undefined;
        if (step.value?.boxedType) resultBoxes.set(enumerator,step.value.boxedType);
        else resultBoxes.delete(enumerator);
        if (!dispose) return !step.done;
      } catch (error) {
        releaseToken?.();
        hasCurrent = false;
        current = undefined;
        resultBoxes.delete(enumerator);
        if (error !== endIterator) throw error;
      } finally { busy = false; }
    }
    const enumerator = Object.freeze({
      get Current() {
        return hasCurrent ? p.copyValue(current,locals.yields) : p.defaultValue(locals.yields,locals.owner);
      },
      MoveNextAsync: () => advance(false),
      DisposeAsync: () => advance(true)
    });
    return enumerator;
  }
  if (body.cooperative && !body.async) {
    // A name match alone (e.g. Console.Write) cannot turn a synchronous
    // method into a Task. Run once and promote only an actual suspension.
    const iterator = execute(body,locals);
    const first = handlers.turn(iterator,'next');
    function finish({value:result}) {
      if (context && (!locals.result || boxes(locals.result))) {
        context.boxedType = result?.boxedType ?? result?.type;
        context.type ??= locals.result ?? result?.type;
      }
      return result?.value;
    }
    if (first.done) return finish(first);
    const task = drive(iterator,false,first).then(step=>preserveTask(finish(step)));
    task.catch(() => {});
    return p.suspend(task);
  }
  const resultType = taskResult(locals.result);
  const nested = ['Task','ValueTask'].includes(simple(resultType));
  // Both suspended returns and ordinary return statements inside this
  // body target T, even when the last await is in a preceding statement.
  const executionFrame = resultType ? {...locals,result:resultType} : locals;
  // A discarded async void call has no observer. Host calls and timer
  // callbacks keep their promise and report failures through their own path.
  const report = context?.discard && locals.result==='void' && p.entryError?.();
  const task = drive(execute(body,executionFrame)).then(({value:result}) => {
    if (boxes(resultType) && result) resultBoxes.set(task,result.boxedType ?? result.type);
    return nested ? preserveTask(result?.value) : result?.value;
  });
  if (report) task.catch(error => {
    if (!signal.aborted) return report(error);
  }).catch(() => {});
  else task.catch(() => {});
  return task;
}
