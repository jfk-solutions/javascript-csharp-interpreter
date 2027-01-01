const timerLimit = 16;
const handlerLimit = 64;

function interval(value) {
  if (!Number.isFinite(value) || value <= 0 || value > 2147483647)
    throw new RangeError('Invalid timer interval');
  return value;
}

function boolean(value) {
  if (typeof value !== 'boolean') throw new TypeError('Expected boolean');
  return value;
}

// Schedule the next tick only after the current handlers have returned. This
// bounds outstanding work when a script awaits something slower than Interval.
export function timers({tick,run,signal,onError,entrySignal,entryError,getInvocationList,tag}) {
  const events = new WeakMap(), active = new Map(), pending = new Map();
  const watching = new WeakSet();

  // Keep the limits session-wide, with one abort listener per owning entry.
  // A one-shot timer can still have an outstanding handler after Stop().
  function watch(owner) {
    if (owner===signal || watching.has(owner)) return;
    watching.add(owner);
    owner.addEventListener('abort',()=>{
      for (const [timer,scope] of active) if (scope===owner) timer.Dispose();
      for (const [timer,scope] of pending) {
        if (scope!==owner) continue;
        timer.Dispose();
        pending.delete(timer);
      }
    },{once:true});
  }
  function ElapsedEventHandler(callback) {
    if (typeof callback !== 'function') throw new TypeError('Expected timer delegate');
    return callback;
  }

  function Timer(delay = 100) {
    tick();
    const owner = entrySignal?.() ?? signal;
    const report = entryError?.() ?? onError;
    let period = interval(delay), autoReset = true, elapsed = null;
    let disposed = false, busy = false, handle;

    function check() {
      if (disposed || signal.aborted || owner.aborted) throw new Error('Timer disposed');
    }

    function cancel() {
      if (handle !== undefined) clearTimeout(handle);
      handle = undefined;
    }

    function schedule() {
      cancel();
      if (!busy && active.has(timer)) handle = setTimeout(fire,Math.ceil(period));
    }

    function Start() {
      check();
      if (active.has(timer)) return;
      if (active.size >= timerLimit) throw new RangeError('Active timer limit exceeded');
      watch(owner);
      active.set(timer,owner);
      schedule();
    }

    function Stop() {
      active.delete(timer);
      cancel();
    }

    function Dispose() {
      Stop();
      disposed = true;
      elapsed = null;
    }

    function fail(error) {
      Stop();
      if (!disposed && !signal.aborted && !owner.aborted && report) {
        try {
          const result = report(error);
          if (result instanceof Promise) result.catch(() => {});
        } catch { /* A host reporting error must not restart the timer. */ }
      }
    }

    function finish() {
      pending.delete(timer);
      busy = false;
      schedule();
    }

    function fire() {
      handle = undefined;
      if (!active.has(timer) || signal.aborted || owner.aborted) return;
      if (!autoReset) Stop();
      if (!elapsed) return schedule();
      if (pending.size >= timerLimit) return fail(new RangeError('Pending timer limit exceeded'));
      busy = true;
      pending.set(timer,owner);
      try {
        const tasks = [];
        const args = Object.freeze({SignalTime:new Date()});
        tag(args,'ElapsedEventArgs','System.Timers.ElapsedEventArgs','EventArgs');
        run(() => {
          for (const handler of getInvocationList(elapsed)) {
            if (owner.aborted || signal.aborted) break;
            tick();
            const result = handler(timer,args);
            if (result instanceof Promise) {
              result.catch(() => {});
              tasks.push(result);
            }
          }
        });
        if (tasks.length) {
          Promise.all(tasks).catch(fail).then(finish);
          return;
        }
      } catch (error) { fail(error); }
      finish();
    }

    const timer = Object.freeze({
      Start, Stop, Dispose,
      get Interval() { return period; },
      set Interval(value) { check(); period = interval(value); schedule(); },
      get AutoReset() { return autoReset; },
      set AutoReset(value) { check(); autoReset = boolean(value); },
      get Enabled() { return active.has(timer); },
      set Enabled(value) { if (boolean(value)) Start(); else Stop(); },
    });
    // Preserve delegate identity, including repeated subscriptions and -=.
    events.set(timer,{
      get: () => elapsed,
      set(value) {
        check();
        if (value != null && typeof value !== 'function') throw new TypeError('Expected timer delegate');
        if (value && getInvocationList(value).length > handlerLimit) throw new RangeError('Timer handler limit exceeded');
        elapsed = value;
      }
    });
    return timer;
  }

  return {
    classes:{Timer,ElapsedEventHandler},
    member(value,key) { if (key === 'Elapsed') return events.get(value); },
    dispose() {
      for (const timer of active.keys()) timer.Dispose();
      for (const timer of pending.keys()) timer.Dispose();
      pending.clear();
    }
  };
}
