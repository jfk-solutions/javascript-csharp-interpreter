import { isDeferred, iterate } from './sequence.js';

// Only bounded, cooperative work is supported. No worker threads are started.
export function tasks({ tick, capture }) {
  const timers = new Map();
  const Task = Object.freeze({
    CompletedTask: Promise.resolve(),
    FromResult(value) { return Promise.resolve(value); },
    Yield: () => Promise.resolve(),
    Delay(delay) {
      tick();
      const ms = typeof delay === 'number' ? delay :
        delay && Object.hasOwn(delay,'TotalMilliseconds') ? delay.TotalMilliseconds : NaN;
      if (!Number.isFinite(ms) || ms < 0 || ms > 2147483647)
        throw new RangeError('Invalid delay');
      if (timers.size >= 64) throw new RangeError('Outstanding timer limit');
      if (ms === 0) return Task.CompletedTask;
      const task = new Promise((resolve,reject) => {
        const handle = setTimeout(() => {
          timers.delete(handle);
          resolve();
        }, Math.trunc(ms));
        timers.set(handle,reject);
      });
      // Disposing a script also cancels delays that nobody has awaited.
      task.catch(() => {});
      return task;
    },
    Run(callback) {
      tick();
      if (typeof callback !== 'function') throw new TypeError('Expected callback');
      const resume = capture();
      const task = Promise.resolve().then(() => resume(() => callback()));
      task.catch(() => {});
      return task;
    },
    WhenAll(...args) {
      const list = args.length === 1 && (Array.isArray(args[0]) || isDeferred(args[0])) ? args[0] : args;
      const values = [];
      for (const task of iterate(list,tick)) {
        if (!(task instanceof Promise)) throw new TypeError('Expected task');
        values.push(task);
      }
      // Unlike Promise.all, a fault does not complete WhenAll early.
      const result = Promise.allSettled(values).then(results => results.map(item => {
        if (item.status === 'rejected') throw item.reason;
        return item.value;
      }));
      result.catch(() => {});
      return result;
    }
  });
  return {
    globals: {Task,ValueTask:Object.freeze({CompletedTask:Task.CompletedTask,FromResult:Task.FromResult})},
    classes: {ValueTask:Task.FromResult},
    member(value,key) {
      if (value instanceof Promise && key === 'ConfigureAwait') return { get: () => () => value };
    },
    dispose() {
      for (const [handle,reject] of timers) {
        clearTimeout(handle);
        reject(new Error('Instance disposed'));
      }
      timers.clear();
    }
  };
}
