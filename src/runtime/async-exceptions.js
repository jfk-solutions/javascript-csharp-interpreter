import { Thrown } from './errors.js';

// Each suspended invocation needs its own handler chain. A filter may call
// another script method, so the chain must never be shared across invocations.
export function asyncExceptions(p,execute,asynchronous,hostFailure) {
  const caught = [];
  let region;

  function search(error) {
    if (!(error instanceof Thrown)) return;
    for (let current = region; current; current = current.outer) {
      if (current.error === error) break;
      current.error = error;
      current.selected = p.selectCatch(current.node,current.frame,error);
      if (current.selected) break;
    }
  }

  // An await in cleanup changes how C# lowers the protected body. The
  // exception is saved, cleanup is awaited and only then is it rethrown.
  function suspendSearch() {
    const saved = region;
    region = undefined;
    return () => { region = saved; };
  }

  function* protect(node,frame) {
    if (!node.catches.length) return yield* execute(node.body,frame);
    const current = region = {node,frame,outer:region};
    try {
      return yield* execute(node.body,frame);
    } catch (error) {
      search(error);
      if (current.error !== error || !current.selected) throw error;
    } finally { region = current.outer; }
    const {clause,frame:handler} = current.selected;
    caught.push(current.error);
    try { return yield* execute(clause.body,handler); }
    finally { caught.pop(); }
  }

  function* handle(node,frame) {
    if (!node.cleanup) return yield* protect(node,frame);
    const restore = asynchronous(node.cleanup) && suspendSearch();
    let fatal = false;
    try {
      try { return yield* protect(node,frame); }
      catch (error) {
        search(error);
        throw error;
      }
    } catch (error) {
      fatal = hostFailure(error);
      throw error;
    } finally {
      if (restore) restore();
      try { yield* execute(node.cleanup,frame); }
      catch (error) { if (!fatal) throw error; }
    }
  }

  return {handle,search,suspendSearch,caught,get active() { return !!region || !!caught.length; }};
}
