// Run every cleanup even if a host unsubscribe or disposal hook fails.
export function cleanup(actions) {
  const failures = [];
  for (const action of actions) {
    try { action?.(); }
    catch (error) { failures.push(error); }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures,'Session cleanup failed');
}

export function entryLifetime(bindings,entries,host) {
  function checkMap(value,name) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new TypeError('Expected an entry '+name+' object');
  }
  checkMap(bindings,'bindings');
  const {globals,classes,onError,onDispose} = bindings;
  if (globals !== undefined) checkMap(globals,'globals');
  if (classes !== undefined) checkMap(classes,'classes');
  for (const [name,fn] of Object.entries({onError,onDispose}))
    if (fn !== undefined && typeof fn !== 'function') throw new TypeError('Expected a function for '+name);
  const controller = new AbortController();
  const entry = {globals,classes,onError,signal:controller.signal,disposed:false,dispose};
  entries.add(entry);
  function dispose() {
    if (!entries.delete(entry)) return;
    entry.disposed = true;
    controller.abort();
    entry.globals = entry.classes = entry.onError = undefined;
    cleanup([()=>host.dispose(entry.signal),onDispose]);
  }
  return entry;
}
