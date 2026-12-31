import { compact } from '../../integer.js';
import { Thrown,makeException } from '../../runtime/errors.js';

export const EnvironmentVariableTarget = Object.freeze({Process:0,User:1,Machine:2});

function variableReader(source,windows) {
  if (!source || typeof source!=='object' || Array.isArray(source))
    throw new TypeError('Expected environment.variables to be a string dictionary');
  const normalize = windows ? key=>key.toUpperCase() : key=>key;
  const snapshot = new Map();
  for (const key of Object.keys(source)) {
    const value = Object.getOwnPropertyDescriptor(source,key)?.value;
    if (!key || /[=\0]/.test(key) || typeof value!=='string' || value.length>1048576)
      throw new TypeError('Invalid entry in environment.variables');
    snapshot.set(normalize(key),value);
  }
  return (key,target=EnvironmentVariableTarget.Process)=>{
    if (key==null) throw new Thrown(makeException('ArgumentNullException','Missing variable name',null,'variable'));
    if (typeof key!=='string') throw new TypeError('Expected variable name');
    if (![0,1,2].includes(target))
      throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid variable target',null,'target'));
    return target===0 ? snapshot.get(normalize(key)) ?? null : null;
  };
}

// Virtual environment supplied by the embedding application. Never consult
// the browser, Node process, or OS for machine-specific properties.
export const PlatformID = Object.freeze({
  Win32S: 0, Win32Windows: 1, Win32NT: 2, WinCE: 3,
  Unix: 4, Xbox: 5, MacOSX: 6, Other: 7,
});

function uptimeClock(clock) {
  if (clock === undefined) {
    // Measure only this interpreter's lifetime. Keep elapsed time monotonic
    // even if the fallback wall clock moves backwards.
    const now = typeof globalThis.performance?.now === 'function'
      ? performance.now.bind(performance) : Date.now;
    const start = now();
    let elapsed = 0;
    return () => elapsed = Math.max(elapsed,Math.trunc(now() - start));
  }
  if (typeof clock !== 'function')
    throw new TypeError('Expected a callback for environment.tickCount64');
  return () => {
    const ms = clock();
    if (typeof ms === 'number' && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER)
      return Math.trunc(ms) || 0;
    if (typeof ms === 'bigint' && ms >= 0n && ms <= 9223372036854775807n)
      return compact(ms);
    throw new RangeError('Expected nonnegative Int64 milliseconds from environment.tickCount64');
  };
}

export function captureEnvironment(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('Expected environment options');
  const machineName = Object.hasOwn(options, 'machineName') ? options.machineName : undefined;
  const platform = Object.hasOwn(options, 'platform') ? options.platform : undefined;
  const processorCount = Object.hasOwn(options, 'processorCount') ? options.processorCount : undefined;
  if (processorCount !== undefined &&
      (!Number.isInteger(processorCount) || processorCount < 1 || processorCount > 2147483647))
    throw new RangeError('Expected a positive Int32 for environment.processorCount');
  const tickCount64 = uptimeClock(Object.hasOwn(options,'tickCount64') ? options.tickCount64 : undefined);
  if (machineName !== undefined && (typeof machineName !== 'string' || machineName.length > 1048576))
    throw new TypeError('Expected a string for environment.machineName');
  if (platform !== undefined && (typeof platform !== 'string' || !Object.hasOwn(PlatformID, platform)))
    throw new TypeError('Expected a PlatformID name for environment.platform');
  const newLine = platform !== undefined && PlatformID[platform] <= PlatformID.WinCE ? '\r\n' : '\n';
  const result = {machineName,platform,newLine,processorCount:processorCount ?? 1,tickCount64};
  if (Object.hasOwn(options,'variables') && options.variables!==undefined)
    result.readVariable = variableReader(options.variables,newLine==='\r\n');
  for (const key of ['osPlatform','osDescription','osArchitecture','processArchitecture','frameworkDescription','runtimeIdentifier']) {
    if (!Object.hasOwn(options,key)) continue;
    const value = options[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 1048576 || key==='osPlatform' && !value.trim())
      throw new TypeError('Expected a string for environment.' + key);
    if (key.endsWith('Architecture') && !['X86','X64','Arm','Arm64','Wasm','S390x','LoongArch64','Armv6','Ppc64le','RiscV64'].includes(value))
      throw new TypeError('Expected an Architecture name for environment.' + key);
    result[key] = value;
  }
  return Object.freeze(result);
}

export function environmentMembers({ machineName, platform, newLine, processorCount, tickCount64, readVariable }) {
  const osVersion = platform === undefined ? undefined : Object.freeze({ Platform: PlatformID[platform] });
  return Object.freeze({
    NewLine: newLine,
    ...(readVariable && {GetEnvironmentVariable:readVariable}),
    ProcessorCount: processorCount,
    get TickCount64() { return tickCount64(); },
    get TickCount() {
      const ms = tickCount64();
      return typeof ms === 'bigint' ? Number(BigInt.asIntN(32,ms)) : ms | 0;
    },
    get MachineName() {
      if (machineName === undefined)
        throw new Error('Environment.MachineName requires the environment.machineName option');
      return machineName;
    },
    get OSVersion() {
      if (platform === undefined)
        throw new Error('Environment.OSVersion.Platform requires the environment.platform option');
      return osVersion;
    },
  });
}
