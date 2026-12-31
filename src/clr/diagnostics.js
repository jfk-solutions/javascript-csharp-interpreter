import { TimeSpan } from './system/dates.js';
import { format } from './system/strings.js';

export function diagnostics({ tag, now = () => performance.now(), environment,
  write = text => console.debug(text.replace(/\r?\n$/, '')) } = {}) {
  // A monotonic clock avoids changes to wall-clock time while measuring an
  // interval. Store complete 100 ns units so elapsed and TimeSpan stay aligned.
  const timestamp = () => Math.floor(now() * 10000);

  function create() {
    let started = null, accumulated = 0;
    const elapsed = () => accumulated + (started === null ? 0 : timestamp() - started);
    const stopwatch = Object.freeze({
      get Elapsed() { return TimeSpan.FromTicks(elapsed()); },
      get ElapsedMilliseconds() { return Math.trunc(elapsed() / 10000); },
      get IsRunning() { return started !== null; },
      Start() { started ??= timestamp(); },
      Stop() {
        accumulated = elapsed();
        started = null;
      },
      Restart() {
        accumulated = 0;
        started = timestamp();
      },
      Reset() {
        accumulated = 0;
        started = null;
      },
    });
    tag?.(stopwatch, 'Stopwatch', 'System.Diagnostics.Stopwatch');
    return stopwatch;
  }

  const Stopwatch = Object.freeze({
    StartNew() {
      const result = create();
      result.Start();
      return result;
    },
  });
  const Debug = Object.freeze({
    WriteLine(message) { write(format(message) + (environment?.newLine ?? '\n')); },
  });
  return { globals: { Stopwatch, Debug }, classes: { Stopwatch: create } };
}
