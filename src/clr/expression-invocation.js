import {withCallContext} from '../runtime/host.js';
import {boxedAt} from '../runtime/boxing.js';
import {Thrown,makeException,isException} from '../runtime/errors.js';
import {delegateSignature} from '../runtime/generics.js';
import {candidate} from '../runtime/bindings.js';

// Only delegates returned by this session's LambdaExpression.Compile enter
// here. Expand params object[] without invoking host index getters.
export function dynamicInvoker(runtime,fn,type) {
  const level = runtime.extraLevels.get(fn)?.[0];
  const signature = delegateSignature(type,runtime.lookupType,level?.owner);
  function invoke(context,hints,...args) {
    const array = args[0];
    if (args.length===1 && array==null && hints[0]?.type!=='object') args = [];
    else if (args.length===1 && Array.isArray(array) &&
        (!hints[0]?.type || /^(?:object|(?:System\.)?Object|string|(?:System\.)?String)\[\]$/.test(hints[0].type))) {
      if (array.length!==signature.args.length) mismatch();
      args = [];
      hints = [];
      for (let i=0;i<array.length;i++) {
        runtime.tick();
        const slot = Object.getOwnPropertyDescriptor(array,i);
        if (!slot || !Object.hasOwn(slot,'value')) throw new TypeError('Expected array data');
        args.push(slot.value);
        hints.push({type:boxedAt(array,i)});
      }
    }
    if (args.length!==signature.args.length) mismatch();
    const inner = {};
    for (let i=0;i<args.length;i++)
      if (args[i]==null && runtime.describe(signature.args[i]).IsValueType)
        args[i] = runtime.defaultValue(signature.args[i]);
    Object.defineProperty(args,Symbol.for('csharp.hints'),{value:hints});
    // Validate before entering the delegate. Errors raised by its body are
    // invocation failures and have a different exception contract.
    if (level && !candidate(level.methods[0],args,[],runtime.isType,runtime.scriptType,level.owner))
      throw new Thrown(makeException('ArgumentException','Arguments do not match the delegate signature.'));
    let value;
    try { value = runtime.call(fn,args,[],inner); }
    catch (e) {
      if (e instanceof Thrown && isException(e.value))
        throw new Thrown(makeException('TargetInvocationException','Exception thrown by the target of an invocation.',e.value));
      throw e;
    }
    context.type = 'object';
    context.boxedType = inner.boxedType ?? signature.result;
    return signature.result==='void' ? null : value;
  }
  function mismatch() {
    throw new Thrown(makeException('TargetParameterCountException','Parameter count mismatch.'));
  }
  return withCallContext((...args)=>invoke({},[],...args),invoke);
}
