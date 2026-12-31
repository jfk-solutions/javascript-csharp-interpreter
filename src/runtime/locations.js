// Preserve the innermost marked expression or statement, also on rethrow.
// Never read message, stack or any property of a value supplied by a host.
const annotated = new WeakSet();
function annotate(error,node) {
  if (!node?.location || annotated.has(error)) return error;
  try {
    if (Error.isError ? Error.isError(error) : error instanceof Error) {
      Object.defineProperty(error,'location',{value:Object.freeze({...node.location}),enumerable:true});
      annotated.add(error);
    }
  } catch {
    // Frozen errors must still reach the caller unchanged.
  }
  return error;
}

export function located(run) {
  return function(node,...args) {
    try { return run(node,...args); }
    catch (error) { throw annotate(error,node); }
  };
}

export function locatedGenerator(run) {
  return function*(node,...args) {
    try { return yield* run(node,...args); }
    catch (error) { throw annotate(error,node); }
  };
}
