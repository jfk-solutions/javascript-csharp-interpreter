import { Thrown } from './errors.js';

// Share the filter search with synchronous helpers, while keeping the
// invocation's stack private across suspension and nested async calls.
export function asyncExceptions(p,execute,asynchronous,hostFailure) {
  const {state,turn,pushRegion,search:searchHandlers} = p.asyncHandlerScope();

  function search(error) {
    if (!(error instanceof Thrown)) return;
    const fatal = searchHandlers(error);
    if (fatal) throw fatal;
  }

  // An await in cleanup changes how C# lowers the protected body. The
  // exception is saved, cleanup is awaited and only then is it rethrown.
  function suspendSearch() {
    const saved = state.region;
    state.region = undefined;
    return () => { state.region = saved; };
  }

  function* protect(node,frame) {
    if (!node.catches.length) return yield* execute(node.body,frame);
    const current = pushRegion(node,frame);
    try {
      return yield* execute(node.body,frame);
    } catch (error) {
      search(error);
      if (current.error !== error || !current.selected) throw error;
    } finally { state.region = current.outer; }
    const {clause,frame:handler} = current.selected;
    state.caught.push(current.error);
    try { return yield* execute(clause.body,handler); }
    finally { state.caught.pop(); }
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

  return {handle,search,suspendSearch,turn};
}
