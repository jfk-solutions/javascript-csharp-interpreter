import { compact } from '../../integer.js';
import { Thrown,makeException } from '../../runtime/errors.js';

export const EnvironmentVariableTarget = Object.freeze({Process:0,User:1,Machine:2});

const SpecialFolder = Object.freeze({
  Desktop:0, Programs:2, MyDocuments:5, Personal:5, Favorites:6, Startup:7, Recent:8,
  SendTo:9, StartMenu:11, MyMusic:13, MyVideos:14, DesktopDirectory:16, MyComputer:17,
  NetworkShortcuts:19, Fonts:20, Templates:21, CommonStartMenu:22, CommonPrograms:23,
  CommonStartup:24, CommonDesktopDirectory:25, ApplicationData:26, PrinterShortcuts:27,
  LocalApplicationData:28, InternetCache:32, Cookies:33, History:34, CommonApplicationData:35,
  Windows:36, System:37, ProgramFiles:38, MyPictures:39, UserProfile:40, SystemX86:41,
  ProgramFilesX86:42, CommonProgramFiles:43, CommonProgramFilesX86:44, CommonTemplates:45,
  CommonDocuments:46, CommonAdminTools:47, AdminTools:48, CommonMusic:53, CommonPictures:54,
  CommonVideos:55, Resources:56, LocalizedResources:57, CommonOemLinks:58, CDBurning:59
});
const SpecialFolderOption = Object.freeze({None:0,DoNotVerify:16384,Create:32768});
const folderIds = new Set(Object.values(SpecialFolder));

function folderReader(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source))
    throw new TypeError('Expected environment.specialFolders to be a string dictionary');
  const paths = new Map();
  for (const key of Object.keys(source)) {
    const path = Object.getOwnPropertyDescriptor(source,key)?.value;
    if (!Object.hasOwn(SpecialFolder,key) || typeof path !== 'string' || path.length > 1048576 ||
        path.includes('\0') || paths.has(SpecialFolder[key]) && paths.get(SpecialFolder[key]) !== path)
      throw new TypeError('Invalid entry in environment.specialFolders');
    paths.set(SpecialFolder[key],path);
  }
  return (folder,option = SpecialFolderOption.None) => {
    if (!folderIds.has(folder) || !Object.values(SpecialFolderOption).includes(option))
      throw new Thrown(makeException('ArgumentException','Invalid special folder or option'));
    if (option === SpecialFolderOption.Create)
      throw new Thrown(makeException('PlatformNotSupportedException','Folder creation is unavailable'));
    return paths.get(folder) ?? '';
  };
}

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
  if (Object.hasOwn(options,'specialFolders') && options.specialFolders !== undefined)
    result.readFolder = folderReader(options.specialFolders);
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

// An unresolved closing percent can also open a subsequent reference.
// Inserted values are literal and are never expanded a second time.
function expandVariables(text,read) {
  if (text == null) throw new Thrown(makeException('ArgumentNullException','Missing text',null,'name'));
  if (typeof text !== 'string') throw new TypeError('Expected a string');
  if (!read) return text;
  let start = text.indexOf('%'), copied = 0, result = '';
  while (start >= 0) {
    const end = text.indexOf('%',start + 1);
    if (end < 0) break;
    const value = read(text.slice(start + 1,end));
    if (value === null) { start = end; continue; }
    if (result.length + start - copied + value.length > 1048576)
      throw new RangeError('Environment expansion limit');
    result += text.slice(copied,start) + value;
    copied = end + 1;
    start = text.indexOf('%',copied);
  }
  if (result.length + text.length - copied > 1048576) throw new RangeError('Environment expansion limit');
  return result + text.slice(copied);
}

export function environmentMembers({ machineName, platform, newLine, processorCount, tickCount64, readVariable, readFolder }) {
  const osVersion = platform === undefined ? undefined : Object.freeze({ Platform: PlatformID[platform] });
  return Object.freeze({
    NewLine: newLine,
    SpecialFolder, SpecialFolderOption,
    ...(readFolder && {GetFolderPath:readFolder}),
    ...(readVariable && {GetEnvironmentVariable:readVariable}),
    ExpandEnvironmentVariables:name=>expandVariables(name,readVariable),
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
