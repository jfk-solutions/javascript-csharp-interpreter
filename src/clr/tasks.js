import { Thrown,makeCancellationException,makeException,isException } from '../runtime/errors.js';
import { preserveTask, resultBoxes, taskValue } from '../runtime/tasks.js';
import { genericMethod, withCallContext } from '../runtime/host.js';
import { markBox } from '../runtime/boxing.js';
import { simple, typeArguments } from '../runtime/types.js';
import { isReference } from '../runtime/references.js';
import { duration,isTimeSpan } from './system/dates.js';
import { isDeferred, iterate } from './sequence.js';

const TaskStatus = Object.freeze({
  Created:0, WaitingForActivation:1, WaitingToRun:2, Running:3,
  WaitingForChildrenToComplete:4, RanToCompletion:5, Canceled:6, Faulted:7
});
const TaskCreationOptions = Object.freeze({None:0, RunContinuationsAsynchronously:64});
const boxes = type => ['object','dynamic'].includes(simple(type));
const maxTimer = 2147483647;

// Record ownership at registration. Timer and promise callbacks usually run
// without a current entry, and the same session can have many active entries.
function ownerSignal(context) {
  const owner = context.entrySignal?.() ?? context.signal;
  if (owner.aborted) throw new Error('Instance disposed');
  return owner;
}

// Keep one abort listener per entry even for a batch of many delays.
const cleanups = new WeakMap();
function onDispose(owner,release) {
  let active = cleanups.get(owner);
  if (!active) {
    cleanups.set(owner,active = new Set());
    owner.addEventListener('abort',()=>{
      for (const cancel of active) cancel();
      active.clear();
    },{once:true});
  }
  active.add(release);
  return ()=>active.delete(release);
}

function taskItem(hints,types) {
  if (types?.[0]) return types[0];
  const type = hints[0]?.type ?? '';
  const task = /(?:^|[<.])Task</.test(type) ? type.slice(type.indexOf('Task<')) : '';
  return typeArguments(task)[0];
}

function milliseconds(value, allowDisabled = false) {
  const ms = isTimeSpan(value) ? Math.trunc(value.TotalMilliseconds) : value;
  if (!Number.isInteger(ms) || ms < (allowDisabled ? -1 : 0) || ms > maxTimer)
    throw new RangeError('Invalid delay');
  return ms;
}

// Only tokens produced by this library can subscribe to internal cancellation.
const controls = new WeakMap();
const defaultTokens = new WeakMap();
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

export function threading(context) {
  const {tick,tag,signal,sleep,registerSleep} = context;
  const timers = new Set();
  // Other lazy CLR modules may check a token before doing synchronous work.
  // Never consult a script or host object's cancellation-shaped properties.
  context.cancellationError = token => control(token)?.canceled ? cancellation(tag,token) : undefined;
  context.subscribeCancellation = (token,notify)=>{
    const state=control(token);
    if (!state?.canCancel) return;
    if (state.canceled) { notify(cancellation(tag,token)); return; }
    const cancel=()=>notify(cancellation(tag,token));
    state.subscriptions.add(cancel);
    return ()=>state.subscriptions.delete(cancel);
  };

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
  defaultTokens.set(signal,None);
  const links = new Set();
  // Async iterator tokens are combined per enumeration, not per method
  // invocation. A canceled or completed iterator must not retain its parents.
  context.registerEnumeratorCancellation?.((argument,enumerator)=>{
    const first = control(argument), second = control(enumerator);
    if (!first?.canCancel) return {token:enumerator ?? None};
    if (!second?.canCancel || argument === enumerator) return {token:argument};
    if (first.canceled || second.canceled) return {token:token({canCancel:true,canceled:true})};
    if (signal.aborted) throw new Error('Instance disposed');
    if (links.size >= 256) throw new RangeError('Linked iterator token limit');
    const owner = ownerSignal(context);
    const source = CancellationTokenSource();
    const value = source.Token;
    function release() {
      if (!links.delete(release)) return;
      detach();
      first.subscriptions.delete(cancel);
      second.subscriptions.delete(cancel);
      source.Dispose();
    }
    function cancel() {
      try { source.Cancel(); }
      finally { release(); }
    }
    const detach = onDispose(owner,release);
    links.add(release);
    first.subscriptions.add(cancel);
    second.subscriptions.add(cancel);
    return {token:value,release};
  });
  function CancellationTokenSource(delay) {
    const owner = ownerSignal(context);
    const state = {canCancel:true,canceled:false,subscriptions:new Set()};
    const value = token(state);
    let disposed = false, handle, detach;
    function check() {
      if (disposed || owner.aborted) throw new Error('CancellationTokenSource disposed');
    }
    function clear() {
      if (handle === undefined) return;
      clearTimeout(handle);
      timers.delete(clear);
      detach();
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
      detach = onDispose(owner,clear);
      timers.add(clear);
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
    const owner = ownerSignal(context);
    let ready = initial, disposed = false;
    function check() {
      if (disposed || owner.aborted) throw new Error('AutoResetEvent disposed');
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
  registerSleep?.(Thread,delay=>{
    tick();
    const ms = milliseconds(delay,true);
    const owner = ownerSignal(context);
    if (timers.size>=64) throw new RangeError('Outstanding timer limit');
    return new Promise((resolve,reject)=>{
      const handle = ms===-1 ? undefined : setTimeout(()=>{ release(); resolve(); },ms);
      function release() {
        detach();
        timers.delete(cancel);
        if (handle!==undefined) clearTimeout(handle);
      }
      function cancel() { release(); reject(new Error('Instance disposed')); }
      const detach = onDispose(owner,cancel);
      timers.add(cancel);
    });
  });
  return {
    globals:{CancellationToken:Object.freeze({None}),Interlocked,Thread,
      Timeout:Object.freeze({Infinite:-1,InfiniteTimeSpan:duration(-1)})},
    defaults:{CancellationToken:()=>None},
    classes:{CancellationTokenSource,AutoResetEvent,CancellationToken:(canceled = false) =>
      canceled ? token({canCancel:true,canceled:true}) : None},
    dispose() {
      for (const release of links) release();
      for (const cancel of timers) cancel();
      timers.clear();
    }
  };
}

// A pending Task.Result never blocks the event loop. Retain the completed
// value or failure privately, including tasks produced by interpreted methods.
export function tasks(context) {
  const { tick, capture, tag, signal, onError, copyValue } = context;
  const timers = new Map(), states = new WeakMap(), pending = new Set();
  const sources = new WeakMap();
  const aggregates = new WeakMap();
  const taskSequences = new WeakSet();
  function notify(state,task) {
    if (!state.listeners) return;
    for (const listener of state.listeners) listener(task);
    state.listeners.clear();
  }
  function track(task,status = TaskStatus.WaitingForActivation) {
    const known = states.get(task);
    if (known) return known;
    const state = {status};
    states.set(task,state);
    tag(task,'Task','System.Threading.Tasks.Task');
    Promise.prototype.then.call(task,value => {
      state.value = taskValue(value);
      state.status = TaskStatus.RanToCompletion;
      notify(state,task);
    },error => {
      state.error = error;
      state.status = state.status !== TaskStatus.Faulted && error instanceof Thrown &&
        ['TaskCanceledException','OperationCanceledException'].includes(error.value?.Name)
        ? TaskStatus.Canceled : TaskStatus.Faulted;
      notify(state,task);
    });
    return state;
  }
  function FromResult(value) {
    const task = Promise.resolve(preserveTask(value));
    // A primitive is already fulfilled and can never reject. Avoid a second
    // promise and callback pair just to publish the same state again. Keep
    // observing object results because host objects can be thenables.
    if (value == null || typeof value !== 'object' && typeof value !== 'function') {
      states.set(task,{status:TaskStatus.RanToCompletion,value});
      tag(task,'Task','System.Threading.Tasks.Task');
      return task;
    }
    const state = track(task);
    state.value = value;
    state.status = TaskStatus.RanToCompletion;
    return task;
  }
  // Both Task and ValueTask expose this generic factory. An explicit T
  // supplies the target type before the argument expression is evaluated.
  context.extraLevels?.set(FromResult,[{methods:[{name:'FromResult',generic:['T'],
    params:['result'],parameters:[{name:'result',type:'T'}]}]}]);
  withCallContext(FromResult,(context,[hint],value)=>{
    const task = FromResult(value);
    if (boxes(context.types?.[0] ?? hint?.type)) resultBoxes.set(task,hint?.boxedType ?? hint?.type);
    return task;
  });
  function failure(exception) {
    if (exception == null) throw new Thrown({Name:'ArgumentNullException',Message:'Expected an exception.'});
    if (!isException(exception)) throw new TypeError('Expected an exception');
    return new Thrown(exception);
  }
  function FromException(exception) {
    const error = failure(exception);
    const task = Promise.reject(error);
    track(task,TaskStatus.Faulted).error = error;
    return task;
  }
  function FromCanceled(token) {
    if (!control(token)?.canceled)
      throw new Thrown({Name:'ArgumentOutOfRangeException',Message:'Expected a canceled token.'});
    return canceled(token);
  }
  function canceled(token) {
    const error = cancellation(tag,token);
    const task = Promise.reject(error);
    track(task,TaskStatus.Canceled).error = error;
    return task;
  }
  // Memory-backed operations can complete before the first await. Publish
  // their status immediately, just like Task.FromResult and Task.FromCanceled.
  context.completedTask = (value,error) => {
    if (!error) return FromResult(value);
    const task = Promise.reject(error);
    const status = error.value?.Name === 'TaskCanceledException' ? TaskStatus.Canceled : TaskStatus.Faulted;
    track(task,status).error = error;
    return task;
  };
  function result(state) {
    if (state.status < TaskStatus.RanToCompletion)
      throw new Error('Task is still pending. Use await instead of blocking.');
    if (state.status !== TaskStatus.RanToCompletion) throw state.error;
    return state.value;
  }
  // Wait wraps script exceptions, unlike await. Expand nested WhenAll failures
  // on demand so unobserved, shared subtrees don't duplicate exception lists.
  function aggregate(state) {
    const stack = [state], inner = [];
    let message = 'One or more errors occurred.';
    while (stack.length) {
      tick();
      const current = stack.pop();
      if (current.faults) {
        for (let i=current.faults.length-1;i>=0;i--) {
          tick();
          stack.push(current.faults[i]);
        }
        continue;
      }
      const error = current.error;
      // Interpreter limits and host failures must never become catchable.
      if (!(error instanceof Thrown) || !isException(error.value)) throw error;
      const item = current.status===TaskStatus.Canceled && error.value.Name!=='TaskCanceledException'
        ? makeCancellationException('TaskCanceledException',error.value.CancellationToken) : error.value;
      if (message.length+item.Message.length+3>1048576) throw new RangeError('String limit');
      inner.push(item);
      message += ' ('+item.Message+')';
    }
    const exception = makeException('AggregateException',message,inner[0]);
    Object.defineProperty(inner,'Count',{value:inner.length});
    aggregates.set(exception,Object.freeze(inner));
    throw new Thrown(exception);
  }
  function wait(state,...args) {
    tick();
    const timed = args.length>0 && !controls.has(args[0]);
    if (args.length>(timed ? 2 : 1)) throw new TypeError('Invalid Task.Wait arguments');
    const timeout = timed ? args[0] : -1;
    const ms = isTimeSpan(timeout) ? Math.trunc(timeout.TotalMilliseconds) : timeout;
    if (!Number.isInteger(ms) || ms < -1 || ms > maxTimer)
      throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid wait timeout.'));
    const token = args[timed ? 1 : 0], cancel = control(token);
    const pending = state.status < TaskStatus.RanToCompletion;
    if (pending && ms===0) return false;
    if (cancel?.canceled && (pending || state.status===TaskStatus.Canceled))
      throw cancellation(tag,token,'OperationCanceledException');
    if (state.status >= TaskStatus.Canceled) aggregate(state);
    result(state); // A pending task cannot be completed by blocking this thread.
    return timed ? true : undefined;
  }
  // Publish completion synchronously for Status, Result and WhenAny. Only
  // the JS promise and user continuations resume on the microtask queue.
  function deferredTask(release) {
    if (pending.size >= 256) throw new RangeError('Pending task continuation limit');
    const owner = ownerSignal(context);
    let resolve, reject;
    const task = new Promise((ok,fail) => { resolve = ok; reject = fail; });
    const state = track(task);
    function finish(status,value,boxedType) {
      if (!pending.delete(cancel)) return false;
      detach();
      release?.();
      state.status = status;
      if (status === TaskStatus.RanToCompletion) {
        state.value = value;
        if (boxedType) resultBoxes.set(task,boxedType);
        resolve(preserveTask(value));
      } else {
        state.error = value;
        reject(value);
      }
      notify(state,task);
      return true;
    }
    function cancel() {
      if (!pending.delete(cancel)) return;
      detach();
      release?.();
      reject(new Error('Instance disposed'));
    }
    const detach = onDispose(owner,cancel);
    pending.add(cancel);
    return {task,state,finish};
  }
  const TaskCompletionSource = genericMethod(([item],...args) => {
    const hasState = args.length === 2 || (args.length === 1 && typeof args[0] !== 'number');
    const options = args[hasState ? 1 : 0] ?? 0;
    if (args.length > 2 || ![0,64].includes(options))
      throw new Thrown({Name:'ArgumentOutOfRangeException',Message:'Invalid task creation options.'});
    const {task,state,finish} = deferredTask();
    state.asyncState = hasState ? args[0] : null;
    state.options = options;
    function complete([hint],values) {
      if (values.length !== (item ? 1 : 0)) throw new TypeError('Invalid SetResult argument count');
      return finish(TaskStatus.RanToCompletion,copyValue(values[0],item),
        boxes(item) ? hint?.boxedType ?? hint?.type : undefined);
    }
    const TrySetResult = (...values)=>complete([],values);
    function TrySetException(exception) {
      return finish(TaskStatus.Faulted,failure(exception));
    }
    function TrySetCanceled(token = defaultTokens.get(signal)) {
      control(token);
      return finish(TaskStatus.Canceled,cancellation(tag,token));
    }
    function check(success) {
      if (!success) throw new Thrown({Name:'InvalidOperationException',Message:'Task has already completed.'});
    }
    const SetResult = (...values)=>check(TrySetResult(...values));
    withCallContext(TrySetResult,(_,hints,...values)=>complete(hints,values));
    withCallContext(SetResult,(_,hints,...values)=>check(complete(hints,values)));
    const source = Object.freeze({
      Task:task, TrySetResult, TrySetException, TrySetCanceled,
      SetResult,
      SetException:error=>check(TrySetException(error)),
      SetCanceled:token=>check(TrySetCanceled(token))
    });
    sources.set(source,item ? 'Task<' + item + '>' : 'Task');
    return source;
  });
  function taskList(args) {
    if (args.length === 1 && args[0] == null)
      throw new Thrown({Name:'ArgumentNullException',Message:'Expected a task sequence.'});
    const list = args.length === 1 && (Array.isArray(args[0]) || isDeferred(args[0])) ? args[0] : args;
    const values = [];
    for (const task of iterate(list,tick)) {
      if (task == null) throw new Thrown({Name:'ArgumentException',Message:'Null task in sequence.'});
      if (!(task instanceof Promise)) throw new TypeError('Expected task');
      track(task);
      values.push(task);
    }
    return values;
  }
  // Only the wait is canceled. Release both losing registrations immediately
  // even when a host promise never settles.
  function waitAsync(task,state,timeout,token) {
    tick();
    let ms = -1;
    if (controls.has(timeout) && token === undefined) token = timeout;
    else {
      if (!isTimeSpan(timeout)) throw new TypeError('Expected TimeSpan or CancellationToken');
      ms = Math.trunc(timeout.TotalMilliseconds);
      if (!Number.isInteger(ms) || ms < -1 || ms > 2147483647)
        throw new Thrown({Name:'ArgumentOutOfRangeException',Message:'Invalid wait timeout.'});
    }
    const source = control(token);
    if (state.status >= TaskStatus.RanToCompletion || ms === -1 && !source?.canCancel) return task;
    if (source?.canceled) return canceled(token);
    const timeoutError = () => new Thrown({Name:'TimeoutException',Message:'The operation has timed out.'});
    if (ms === 0) return FromException(timeoutError().value);
    if (ms > 0 && timers.size >= 64) throw new RangeError('Outstanding timer limit');
    let handle;
    const wait = deferredTask(() => {
      if (handle !== undefined) {
        clearTimeout(handle);
        timers.delete(handle);
      }
      state.listeners.delete(complete);
      source?.subscriptions?.delete(cancel);
    });
    function complete() {
      wait.finish(state.status,state.status === TaskStatus.RanToCompletion ? state.value : state.error,
        resultBoxes.get(task));
    }
    function cancel() { wait.finish(TaskStatus.Canceled,cancellation(tag,token)); }
    (state.listeners ??= new Set()).add(complete);
    source?.subscriptions?.add(cancel);
    if (ms > 0) {
      handle = setTimeout(()=>wait.finish(TaskStatus.Faulted,timeoutError()),ms);
      timers.set(handle,()=>clearTimeout(handle));
    }
    return wait.task;
  }
  // Detach losing callbacks as soon as one task completes. Promise.race
  // would retain one callback per call on every unfinished input promise.
  function WhenAny(...args) {
    const list = taskList(args);
    if (!list.length) throw new Thrown({Name:'ArgumentException',Message:'Expected at least one task.'});
    const ready = list.find(task => states.get(task).status >= TaskStatus.RanToCompletion);
    if (ready) return FromResult(ready);
    const outer = deferredTask(() => {
      for (const task of list) states.get(task).listeners.delete(win);
    });
    function win(task) { outer.finish(TaskStatus.RanToCompletion,task); }
    for (const task of list) (states.get(task).listeners ??= new Set()).add(win);
    return outer.task;
  }
  // Observe completions from the call onwards, including those before the
  // first move. Only the first enumerator to move consumes the sequence.
  function WhenEach(...args) {
    const remaining = new Map(), queue = [];
    for (const task of taskList(args)) {
      if (states.get(task).status >= TaskStatus.RanToCompletion) queue.push(task);
      else remaining.set(task,(remaining.get(task) ?? 0) + 1);
    }
    const owner = ownerSignal(context);
    let claimed = false, index = 0, wake, detach;
    function release() {
      detach?.();
      pending.delete(release);
      for (const task of remaining.keys()) states.get(task).listeners.delete(done);
      // Another entry may have started a move on this sequence. Its own
      // signal stays live when the producing entry goes away.
      if (owner.aborted) wake?.();
      remaining.clear();
      queue.length = 0;
    }
    function done(task) {
      const count = remaining.get(task);
      remaining.delete(task);
      if (!remaining.size) {
        detach();
        pending.delete(release);
      }
      for (let i=0; i<count; i++) queue.push(task);
      wake?.();
    }
    if (remaining.size) {
      if (pending.size >= 256) throw new RangeError('Pending task continuation limit');
      detach = onDispose(owner,release);
      pending.add(release);
      for (const task of remaining.keys()) (states.get(task).listeners ??= new Set()).add(done);
    }
    function open(token) {
      const source = control(token);
      let active = false, closed = false, current;
      function close() {
        if (active) release();
        active = false;
        closed = true;
        current = undefined;
      }
      function consume() {
        current = queue[index];
        queue[index++] = undefined;
      }
      function MoveNextAsync() {
        if (owner.aborted) throw new Error('Instance disposed');
        if (closed || !active && claimed) return FromResult(false);
        if (wake) throw new Thrown({Name:'InvalidOperationException',Message:'A move is already pending.'});
        claimed = active = true;
        if (index >= queue.length && !remaining.size) {
          close();
          return FromResult(false);
        }
        if (source?.canceled) {
          close();
          return canceled(token);
        }
        if (index < queue.length) {
          consume();
          return FromResult(true);
        }
        const move = deferredTask(()=>{
          source?.subscriptions?.delete(cancel);
          wake = undefined;
        });
        function cancel() {
          close();
          move.finish(TaskStatus.Canceled,cancellation(tag,token));
        }
        source?.subscriptions?.add(cancel);
        wake = ()=>{
          if (owner.aborted) {
            move.finish(TaskStatus.Faulted,new Error('Instance disposed'));
            return;
          }
          consume();
          move.finish(TaskStatus.RanToCompletion,true);
        };
        return move.task;
      }
      return Object.freeze({
        get Current() { return current; },
        MoveNextAsync,
        DisposeAsync() {
          if (active && wake) throw new Thrown({Name:'NotSupportedException',Message:'A move is still pending.'});
          close();
          return Task.CompletedTask;
        }
      });
    }
    function configured(token) {
      const sequence = Object.freeze({
        GetAsyncEnumerator: supplied=>open(token ?? supplied),
        WithCancellation: configured,
        ConfigureAwait: ()=>sequence
      });
      taskSequences.add(sequence);
      return sequence;
    }
    return configured();
  }
  function WhenAll(...args) {
    const values = taskList(args);
    // Register once per distinct pending task, but preserve duplicates and
    // input order in the result. A failure still waits for all other inputs.
    const remaining = new Set(values.filter(task=>states.get(task).status < TaskStatus.RanToCompletion));
    function collect(outer) {
      const fault = values.find(task=>states.get(task).status === TaskStatus.Faulted);
      const failed = fault ?? values.find(task=>states.get(task).status === TaskStatus.Canceled);
      if (failed) {
        const {status,error} = states.get(failed);
        if (fault) outer.faults = values.map(task=>states.get(task)).filter(s=>s.status===TaskStatus.Faulted);
        return [status,error];
      }
      const output = values.map(task=>states.get(task).value);
      for (let i=0; i<output.length; i++) {
        const box = resultBoxes.get(values[i]);
        if (box) markBox(output,i,box);
      }
      return [TaskStatus.RanToCompletion,output];
    }
    if (!remaining.size) {
      const details = {};
      const [status,value] = collect(details);
      if (status === TaskStatus.RanToCompletion) return FromResult(value);
      const failed = Promise.reject(value);
      Object.assign(track(failed,status),details,{error:value});
      return failed;
    }
    const outer = deferredTask(()=>{
      for (const task of remaining) states.get(task).listeners.delete(done);
    });
    function done(task) {
      remaining.delete(task);
      if (!remaining.size) outer.finish(...collect(outer.state));
    }
    for (const task of remaining) (states.get(task).listeners ??= new Set()).add(done);
    return outer.task;
  }
  function awaiter(state,task,receiverType) {
    function register(callback) {
      if (typeof callback !== 'function') throw new TypeError('Expected callback');
      if (pending.size >= 256) throw new RangeError('Pending task continuation limit');
      const resume = capture();
      const owner = ownerSignal(context);
      const report = context.entryError?.() ?? onError;
      function cancel() {
        detach();
        pending.delete(cancel);
        state.listeners?.delete(ready);
      }
      function ready() {
        Promise.resolve().then(() => {
          cancel();
          if (!owner.aborted) return resume(callback);
        }).catch(error => {
          if (!owner.aborted) return report?.(error);
        }).catch(() => {});
      }
      const detach = onDispose(owner,cancel);
      pending.add(cancel);
      if (state.status >= TaskStatus.RanToCompletion) ready();
      else (state.listeners ??= new Set()).add(ready);
    }
    const GetResult = () => result(state);
    withCallContext(GetResult,context=>{
      context.type = typeArguments(receiverType ?? '')[0];
      context.boxedType = resultBoxes.get(task);
      return GetResult();
    });
    return Object.freeze({
      get IsCompleted() { return state.status >= TaskStatus.RanToCompletion; },
      GetResult, OnCompleted:register, UnsafeOnCompleted:register
    });
  }
  const Task = Object.freeze({
    CompletedTask: FromResult(),
    FromResult, FromException, FromCanceled, WhenAny, WhenEach, WhenAll,
    Yield: () => Promise.resolve(),
    Delay(delay,token) {
      tick();
      const span = isTimeSpan(delay);
      const ms = span ? Math.trunc(delay.TotalMilliseconds) : delay;
      if (!Number.isInteger(ms) || ms < -1 || ms > (span ? 4294967294 : maxTimer))
        throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid delay',null,
          span ? 'delay' : 'millisecondsDelay'));
      const source = control(token);
      if (source?.canceled) return canceled(token);
      if (ms === 0) return Task.CompletedTask;
      if (timers.size >= 64) throw new RangeError('Outstanding timer limit');
      const owner = ownerSignal(context);
      const task = new Promise((resolve,reject) => {
        let handle;
        function release() {
          detach();
          if (handle !== undefined) clearTimeout(handle);
          timers.delete(release);
          source?.subscriptions?.delete(cancel);
        }
        function cancel() {
          release();
          const state = states.get(task);
          state.status = TaskStatus.Canceled;
          state.error = cancellation(tag,token);
          reject(state.error);
          notify(state,task);
        }
        // A TimeSpan delay can exceed a browser timer's signed 32-bit range.
        // Keep one registration for all slices, or none on the host for -1.
        function schedule(remaining) {
          const slice = Math.min(remaining,maxTimer);
          handle = setTimeout(() => {
            if (remaining > slice) return schedule(remaining-slice);
            release();
            states.get(task).status = TaskStatus.RanToCompletion;
            resolve();
          },slice);
        }
        function dispose() { release(); reject(new Error('Instance disposed')); }
        const detach = onDispose(owner,dispose);
        if (ms !== -1) schedule(ms);
        timers.set(release,dispose);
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
      const owner = ownerSignal(context);
      const work = Promise.resolve().then(() => {
        if (owner.aborted) throw new Error('Instance disposed');
        if (source?.canceled) throw cancellation(tag,token);
        state.status = TaskStatus.Running;
        return resume(() => callback());
      });
      // A host callback may return a promise which never settles. Disposal
      // rejects the script task even if the host cannot cancel its operation.
      const task = new Promise((resolve,reject)=>{
        const detach = onDispose(owner,()=>reject(new Error('Instance disposed')));
        work.then(value=>{ detach(); resolve(value); },error=>{ detach(); reject(error); });
      });
      const state = track(task,TaskStatus.WaitingToRun);
      return task;
    }
  });
  const ValueTask = Object.freeze({CompletedTask:Task.CompletedTask,FromResult,FromException,FromCanceled});
  const defaultValueTask = ([type]) => type ? FromResult(context.defaultValue(type)) : Task.CompletedTask;
  return {
    globals: {Task,TaskStatus,TaskCreationOptions,ValueTask},
    defaults: {ValueTask:defaultValueTask},
    classes: {TaskCompletionSource,ValueTask:genericMethod((types,...args)=>
      !args.length ? defaultValueTask(types) : args[0] instanceof Promise ? args[0] : FromResult(args[0]))},
    convert(value) {
      if (value instanceof Promise) track(value);
    },
    member(value,key,{receiverType} = {}) {
      if (key==='InnerExceptions' && aggregates.has(value))
        return {get:()=>aggregates.get(value),type:'ReadOnlyCollection<Exception>'};
      if (key === 'Task' && sources.has(value)) return {get:()=>value.Task,type:sources.get(value)};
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
      if (taskSequences.has(value) && (key === 'WithCancellation' || key === 'ConfigureAwait'))
        return {get:()=>value[key],result:receiverType};
      if (value === Task && (key === 'WhenAny' || key === 'WhenEach')) {
        return {get:()=>Task[key],result(hints,types) {
          const item = taskItem(hints,types);
          const outer = key === 'WhenAny' ? 'Task' : 'IAsyncEnumerable';
          return outer + (item ? '<Task<' + item + '>>' : '<Task>');
        }};
      }
      if (value === Task && key === 'WhenAll') {
        return {get:()=>Task.WhenAll,result(hints,types) {
          const item = taskItem(hints,types);
          return item ? 'Task<' + item + '[]>' : 'Task';
        }};
      }
      if ((value === Task || value === ValueTask) && ['FromResult','FromException','FromCanceled'].includes(key)) {
        return {get:()=>value[key],result(hints,types) {
          const item = types?.[0] ?? (key === 'FromResult' ? hints[0]?.type : undefined);
          if (item) return (value === Task ? 'Task<' : 'ValueTask<') + item + '>';
        }};
      }
      if (!(value instanceof Promise)) return;
      const state = track(value);
      switch (key) {
        case 'Wait':
          if (simple(receiverType ?? '')==='ValueTask') return;
          return {get:()=>(...args)=>wait(state,...args),result:hints=>
            hints?.length && simple(hints[0]?.type ?? '')!=='CancellationToken' ? 'bool' : 'void'};
        case 'WaitAsync': return {get:()=> (timeout,token)=>waitAsync(value,state,timeout,token),result:receiverType};
        case 'AsTask': return {get:()=>()=>value,result:receiverType?.replace('ValueTask','Task')};
        case 'GetAwaiter': return {get:()=>()=>awaiter(state,value,receiverType)};
        case 'ConfigureAwait': return {get:()=>()=>value,result:receiverType};
        case 'Result': return {get:()=>result(state),type:/Task<(.+)>$/.exec(receiverType)?.[1],boxedType:resultBoxes.get(value)};
        case 'Status': return {get:()=>state.status};
        case 'AsyncState': return {get:()=>state.asyncState ?? null};
        case 'CreationOptions': return {get:()=>state.options ?? 0};
        case 'IsCompleted': return {get:()=>state.status >= TaskStatus.RanToCompletion};
        case 'IsCompletedSuccessfully': return {get:()=>state.status === TaskStatus.RanToCompletion};
        case 'IsFaulted': return {get:()=>state.status === TaskStatus.Faulted};
        case 'IsCanceled': return {get:()=>state.status === TaskStatus.Canceled};
      }
    },
    dispose() {
      for (const cancel of pending) cancel();
      for (const cancel of timers.values()) cancel();
      timers.clear();
    }
  };
}
