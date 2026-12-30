import { deferred } from '../clr/sequence.js';
import { cell } from './bindings.js';

// Parameters are captured on invocation, then copied for each enumeration.
// The receiver and the enclosing scope of a local function remain shared.
export function iteratorBody(p, body, locals) {
  const parameters = Array.from(locals.bindings, ([name,ref]) => [name,ref.type,ref.get()]);
  const sequence = deferred(function* enumerate() {
    const frame = p.scope(locals.parent,locals.receiver);
    frame.result = locals.result;
    frame.checked = locals.checked;
    for (const [name,type,value] of parameters) frame.bindings.set(name,cell(value,type));

    // Inside a script, charge each step to the active caller. A host starting
    // an enumeration gets one budget shared across all next/return calls.
    let resumeHost;
    function advance(fn) {
      if (p.running()) return p.resume(fn);
      if (resumeHost) return resumeHost(fn);
      return p.run(() => {
        resumeHost = p.capture();
        return fn();
      });
    }

    const iterator = p.execute(body,frame);
    let suspended = false;
    try {
      for (;;) {
        suspended = false;
        const step = advance(() => iterator.next());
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
