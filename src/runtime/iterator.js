import { deferred } from '../clr/sequence.js';
import { cell } from './bindings.js';
import { typeArguments } from './types.js';

// Parameters are captured on invocation, then copied for each enumeration.
// The receiver and the enclosing scope of a local function remain shared.
export function iteratorFrames(p, locals) {
  const parameters = Array.from(locals.bindings, ([name,ref]) => [name,ref.type,ref.get(),ref.boxedType]);
  const yields = typeArguments(locals.result ?? '')[0] ?? 'object';
  return () => {
    const frame = {...locals,bindings:new Map(),yields};
    for (const [name,type,value,boxedType] of parameters) {
      const binding = cell(p.copyValue(value,type),type,p.convert);
      binding.boxedType = boxedType;
      frame.bindings.set(name,binding);
    }
    return frame;
  };
}

export function iteratorRunner(p) {
  // Inside a script, charge each step to the active caller. A host starting
  // an enumeration gets one budget shared across all next/return calls.
  let resumeHost;
  return p.bindEntry(function advance(fn) {
    if (p.running()) return p.resume(fn);
    if (resumeHost) return resumeHost(fn);
    return p.run(() => {
      resumeHost = p.capture();
      return fn();
    });
  });
}

export function iteratorBody(p, body, locals) {
  const createFrame = iteratorFrames(p,locals);
  // The iterator may first be consumed from another entry. Remember the
  // producer now, but give each enumeration its own host-side budget.
  const createRunner = p.bindEntry(() => iteratorRunner(p));
  const sequence = deferred(function* enumerate() {
    const advance = createRunner();
    let iterator;
    let suspended = false;
    try {
      for (;;) {
        suspended = false;
        const step = advance(() => (iterator ??= p.execute(body,createFrame())).next());
        if (step.done) return;
        suspended = true;
        yield step.value;
      }
    } finally {
      // Returning the generator unwinds the exact suspended scopes, including
      // nested foreach, using and finally blocks, without executing the tail.
      if (suspended) advance(() => iterator.return());
    }
  });
  return /(?:^|\.)IEnumerator(?:<|$)/.test(locals.result) ? sequence.GetEnumerator() : sequence;
}
