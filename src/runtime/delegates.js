import { getInvocationList } from './operators.js';

// Delegate.Method describes the final invocation in a multicast delegate.
// Only declaration metadata registered by this interpreter instance may
// supply a name. Never inspect a callable, its receiver or a host property.
export function delegateMethod(target,methodGroups) {
  const last = getInvocationList(target).at(-1);
  const levels = methodGroups.get(last);
  if (!levels) return;
  // Every overload in this group has the same source name. Reading it
  // requires neither overload selection nor an invocation of the delegate.
  const Name = levels[0].methods[0].name;
  const method = Object.freeze({Name});
  return {type:'System.Reflection.MethodInfo',property:true,get:()=>method};
}
