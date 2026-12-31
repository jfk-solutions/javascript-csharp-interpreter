import { Thrown,makeCancellationException } from '../runtime/errors.js';
import { isReference } from '../runtime/references.js';
import { isTimeSpan } from './system/dates.js';
import { isDeferred, iterate } from './sequence.js';

const TaskStatus = Object.freeze({
  Created:0, WaitingForActivation:1, WaitingToRun:2, Running:3,
  WaitingForChildrenToComplete:4, RanToCompletion:5, Canceled:6, Faulted:7
});

function milliseconds(value, allowDisabled = false) {
  const ms = isTimeSpan(value) ? Math.trunc(value.TotalMilliseconds) : value;
  if (!Number.isInteger(ms) || ms < (allowDisabled ? -1 : 0) || ms > 2147483647)
    throw new RangeError('Invalid delay');
  return ms;
}

// Only tokens produced by this library can subscribe to internal cancellation.
const controls = new WeakMap();
function control(token) {
  if (token == null) return;
  const state = controls.get(token);
  if (!state) throw new TypeError('Expected CancellationToken');
  return state;
}

function cancellation(tag, token, name = 'TaskCanceledException') {
  const value = makeCancellationException(name,token);
  tag(value,'OperationCanceledException','System.OperationCanceledException',name);
  return new Thrown(value);
}

export function threading({tick,tag,signal,sleep}) {
  const timers = new Set();

  function token(state) {
    const value = Object.freeze({
      get CanBeCanceled() { return state.canCancel; },
      get IsCancellationRequested() { return state.canceled; },
      ThrowIfCancellationRequested() {
        if (state.canceled) throw cancellation(tag,value,'OperationCanceledException');
      }
    });
    controls.set(value,state);
    tag(value,'CancellationToken','System.Threading.CancellationToken');
    return value;
  }

  const None = token({canCancel:false,canceled:false});
  function CancellationTokenSource(delay) {
    const state = {canCancel:true,canceled:false,subscriptions:new Set()};
    const value = token(state);
    let disposed = false, handle;
    function check() {
      if (disposed || signal.aborted) throw new Error('CancellationTokenSource disposed');
    }
    function clear() {
      if (handle === undefined) return;
      clearTimeout(handle);
      timers.delete(handle);
      handle = undefined;
    }
    function Cancel() {
      check();
      clear();
      if (state.canceled) return;
      state.canceled = true;
      for (const notify of state.subscriptions) notify();
      state.subscriptions.clear();
    }
    function CancelAfter(timeout) {
      check();
      const ms = milliseconds(timeout,true);
      if (state.canceled) return;
      clear();
      if (ms === -1) return;
      if (timers.size >= 64) throw new RangeError('Outstanding cancellation timer limit');
      handle = setTimeout(Cancel,ms);
      timers.add(handle);
    }
    if (delay !== undefined) CancelAfter(delay);
    const source = Object.freeze({
      get Token() { check(); return value; },
      get IsCancellationRequested() { return state.canceled; },
      Cancel, CancelAfter,
      Dispose() { clear(); disposed = true; }
    });
    tag(source,'CancellationTokenSource','System.Threading.CancellationTokenSource','IDisposable');
    return source;
  }

  // Signals are consumed synchronously. A wait that would block the JS thread
  // is rejected instead of simulating a timeout.
  function AutoResetEvent(initial) {
    if (typeof initial !== 'boolean') throw new TypeError('Expected initial event state');
    let ready = initial, disposed = false;
    function check() {
      if (disposed || signal.aborted) throw new Error('AutoResetEvent disposed');
    }
    const value = Object.freeze({
      Set() { check(); ready = true; return true; },
      Reset() { check(); ready = false; return true; },
      WaitOne(timeout = -1) {
        check();
        const ms = milliseconds(timeout,true);
        if (!ready && ms !== 0) throw new Error('Blocking waits are unavailable');
        const result = ready;
        ready = false;
        return result;
      },
      Dispose() { disposed = true; }
    });
    tag(value,'AutoResetEvent','EventWaitHandle','WaitHandle','IDisposable');
    return value;
  }

  const Interlocked = Object.freeze({
    Increment(ref) {
      tick();
      if (!isReference(ref) || ref.modifier !== 'ref')
        throw new TypeError('Expected writable reference');
      const value = ref.get();
      if (!Number.isInteger(value)) throw new TypeError('Expected integer');
      const result = (value + 1) | 0;
      ref.set(result);
      return result;
    }
  });

  const Thread = Object.freeze({
    Sleep(delay) {
      tick();
      const ms = milliseconds(delay);
      if (!sleep) throw new Thrown({Name:'PlatformNotSupportedException',
        Message:'Thread.Sleep requires a synchronous host adapter. Use await Task.Delay for cooperative waiting.'});
      const result = sleep(ms);
      if (result !== undefined) throw new TypeError('Thread.Sleep callback must return void');
    }
  });
  return {
    globals:{CancellationToken:Object.freeze({None}),Interlocked,Thread},
    classes:{CancellationTokenSource,AutoResetEvent,CancellationToken:(canceled = false) =>
      canceled ? token({canCancel:true,canceled:true}) : None},
    dispose() {
      for (const handle of timers) clearTimeout(handle);
      timers.clear();
    }
  };
}

// A pending Task.Result never blocks the event loop. Retain the completed
// value or failure privately, including tasks produced by interpreted methods.
export function tasks({ tick, capture, tag }) {
  const timers = new Map(), states = new WeakMap();
  function track(task,status = TaskStatus.WaitingForActivation) {
    if (states.has(task)) return states.get(task);
    const state = {status};
    states.set(task,state);
    tag(task,'Task','System.Threading.Tasks.Task');
    Promise.prototype.then.call(task,value => {
      state.value = value;
      state.status = TaskStatus.RanToCompletion;
    },error => {
      state.error = error;
      state.status = error instanceof Thrown && ['TaskCanceledException','OperationCanceledException'].includes(error.value?.Name)
        ? TaskStatus.Canceled : TaskStatus.Faulted;
    });
    return state;
  }
  function FromResult(value) {
    const task = Promise.resolve(value);
    const state = track(task);
    if (!(value instanceof Promise)) {
      state.value = value;
      state.status = TaskStatus.RanToCompletion;
    }
    return task;
  }
  function canceled(token) {
    const error = cancellation(tag,token);
    const task = Promise.reject(error);
    track(task,TaskStatus.Canceled).error = error;
    return task;
  }
  function result(state) {
    if (state.status < TaskStatus.RanToCompletion)
      throw new Error('Task is still pending. Use await instead of blocking.');
    if (state.status !== TaskStatus.RanToCompletion) throw state.error;
    return state.value;
  }
  const Task = Object.freeze({
    CompletedTask: FromResult(),
    FromResult,
    Yield: () => Promise.resolve(),
    Delay(delay,token) {
      tick();
      const ms = milliseconds(delay);
      const source = control(token);
      if (source?.canceled) return canceled(token);
      if (ms === 0) return Task.CompletedTask;
      if (timers.size >= 64) throw new RangeError('Outstanding timer limit');
      const task = new Promise((resolve,reject) => {
        function release() {
          clearTimeout(handle);
          timers.delete(handle);
          source?.subscriptions?.delete(cancel);
        }
        function cancel() {
          release();
          const state = states.get(task);
          state.status = TaskStatus.Canceled;
          state.error = cancellation(tag,token);
          reject(state.error);
        }
        const handle = setTimeout(() => {
          release();
          states.get(task).status = TaskStatus.RanToCompletion;
          resolve();
        },ms);
        timers.set(handle,() => { release(); reject(new Error('Instance disposed')); });
        source?.subscriptions?.add(cancel);
      });
      track(task);
      return task;
    },
    Run(callback,token) {
      tick();
      if (typeof callback !== 'function') throw new TypeError('Expected callback');
      const source = control(token);
      if (source?.canceled) return canceled(token);
      const resume = capture();
      const task = Promise.resolve().then(() => {
        if (source?.canceled) throw cancellation(tag,token);
        state.status = TaskStatus.Running;
        return resume(() => callback());
      });
      const state = track(task,TaskStatus.WaitingToRun);
      return task;
    },
    WhenAll(...args) {
      const list = args.length === 1 && (Array.isArray(args[0]) || isDeferred(args[0])) ? args[0] : args;
      const values = [];
      for (const task of iterate(list,tick)) {
        if (!(task instanceof Promise)) throw new TypeError('Expected task');
        values.push(task);
      }
      if (!values.length) return FromResult([]);
      // Unlike Promise.all, a fault does not complete WhenAll early.
      const all = Promise.allSettled(values).then(results => {
        const failed = results.find(item => item.status === 'rejected' &&
          !(item.reason instanceof Thrown && item.reason.value?.Name === 'TaskCanceledException'));
        if (failed) throw failed.reason;
        return results.map(item => {
          if (item.status === 'rejected') throw item.reason;
          return item.value;
        });
      });
      track(all);
      return all;
    }
  });
  const ValueTask = Object.freeze({CompletedTask:Task.CompletedTask,FromResult});
  return {
    globals: {Task,TaskStatus,ValueTask},
    classes: {ValueTask:FromResult},
    convert(value) {
      if (value instanceof Promise) track(value);
    },
    member(value,key,{receiverType} = {}) {
      if (value === Task && key === 'Run') {
        return {get:()=>Task.Run,result(hints,types) {
          const lambda = hints[0]?.lambda;
          const body = lambda?.body;
          const expr = body?.kind === 'return' ? body.expr : undefined;
          const item = types?.[0] ?? lambda?.result ??
            (expr?.kind === 'cast' ? expr.name : expr?.numericType);
          if (item) return /^(?:System\.Threading\.Tasks\.)?Task</.test(item) ? item : 'Task<' + item + '>';
        }};
      }
      if ((value === Task || value === ValueTask) && key === 'FromResult') {
        return {get:()=>FromResult,result(hints,types) {
          const item = types?.[0] ?? hints[0]?.type;
          if (item) return (value === Task ? 'Task<' : 'ValueTask<') + item + '>';
        }};
      }
      if (!(value instanceof Promise)) return;
      const state = track(value);
      switch (key) {
        case 'ConfigureAwait': return {get:()=>()=>value,result:receiverType};
        case 'Result': return {get:()=>result(state),type:/Task<(.+)>$/.exec(receiverType)?.[1]};
        case 'Status': return {get:()=>state.status};
        case 'IsCompleted': return {get:()=>state.status >= TaskStatus.RanToCompletion};
        case 'IsCompletedSuccessfully': return {get:()=>state.status === TaskStatus.RanToCompletion};
        case 'IsFaulted': return {get:()=>state.status === TaskStatus.Faulted};
        case 'IsCanceled': return {get:()=>state.status === TaskStatus.Canceled};
      }
    },
    dispose() {
      for (const cancel of timers.values()) cancel();
      timers.clear();
    }
  };
}
