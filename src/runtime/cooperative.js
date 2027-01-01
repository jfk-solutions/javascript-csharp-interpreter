import { hostCall } from './host.js';

// Names only identify possible suspension sites. Register the actual bound
// CLR methods per session so unrelated script or host calls stay synchronous.
export function cooperativeCalls(host) {
  const pending = new WeakSet();
  function suspend(task) {
    pending.add(task);
    return task;
  }
  function call(fn,args,context) {
    const implementation = host.alternatives.get(fn);
    const result = hostCall(implementation ?? fn,args,context.types,context);
    return implementation && result instanceof Promise ? suspend(result) : result;
  }
  return {register:host.register,call,suspend,suspended:value=>pending.has(value)};
}
