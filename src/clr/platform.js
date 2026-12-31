import { Thrown } from '../runtime/errors.js';
import { simple } from '../runtime/types.js';

// Values follow System.Runtime.InteropServices.Architecture. Keep the display
// name together with the value so ToString() and numeric casts both work.
const architectureNames = [
  'X86', 'X64', 'Arm', 'Arm64', 'Wasm', 'S390x', 'LoongArch64', 'Armv6', 'Ppc64le', 'RiscV64',
];
const platformIds = new Map([
  ['Win32S','WINDOWS'], ['Win32Windows','WINDOWS'], ['Win32NT','WINDOWS'], ['WinCE','WINDOWS'],
  ['MacOSX','OSX'],
]);

export function platform({environment = {}, tag}) {
  const platforms = new Map(), platformNames = new WeakMap(), codes = new WeakMap();
  let nameLength = 0;
  function create(name) {
    if (name == null) throw new Thrown({Name:'ArgumentNullException',Message:'Missing platform name'});
    if (typeof name !== 'string' || name.length === 0)
      throw new Thrown({Name:'ArgumentException',Message:'Expected a non-empty platform name'});
    if (name.length > 1048576) throw new RangeError('String limit');
    const key = name.toUpperCase();
    if (!platforms.has(key)) {
      if (nameLength + key.length > 1048576) throw new RangeError('Platform name limit');
      nameLength += key.length;
      const item = Object.freeze({ToString:()=>key,Equals:other=>other === item});
      tag?.(item,'OSPlatform','System.Runtime.InteropServices.OSPlatform');
      platforms.set(key,item);
      platformNames.set(item,key);
    }
    return platforms.get(key);
  }
  const OSPlatform = Object.freeze({
    Linux:create('LINUX'), Windows:create('WINDOWS'), OSX:create('OSX'), FreeBSD:create('FREEBSD'),
    Create:create,
  });
  const Architecture = Object.freeze(Object.fromEntries(architectureNames.map((name,code)=>{
    const item = Object.freeze({
      ToString(format) {
        if (format === 'D' || format === 'd') return String(code);
        if (format === 'X' || format === 'x') return code.toString(16).padStart(8,'0').toUpperCase();
        return name;
      },
      Equals:other=>other === item,
    });
    codes.set(item,code);
    tag?.(item,'Architecture','System.Runtime.InteropServices.Architecture');
    return [name,item];
  })));

  // All platform data comes from the interpreter's captured virtual environment.
  // A generic PlatformID.Unix alone cannot distinguish Linux from other OSes.
  function option(key) {
    return Object.hasOwn(environment,key) ? environment[key] : undefined;
  }
  function requireOption(key) {
    const value = option(key);
    if (value === undefined)
      throw new Error('RuntimeInformation requires the environment.' + key + ' option');
    return value;
  }
  function architecture(key) {
    const name = requireOption(key);
    if (!Object.hasOwn(Architecture,name)) throw new TypeError('Invalid environment.' + key);
    return Architecture[name];
  }
  const RuntimeInformation = Object.freeze({
    IsOSPlatform(item) {
      if (!platformNames.has(item)) throw new TypeError('Expected an OSPlatform value');
      const current = option('osPlatform') ?? platformIds.get(option('platform')) ?? requireOption('osPlatform');
      return current.toUpperCase() === platformNames.get(item);
    },
    get OSDescription() { return requireOption('osDescription'); },
    get OSArchitecture() { return architecture('osArchitecture'); },
    get ProcessArchitecture() { return architecture('processArchitecture'); },
    get FrameworkDescription() { return requireOption('frameworkDescription'); },
    get RuntimeIdentifier() { return requireOption('runtimeIdentifier'); },
  });
  return {
    globals:{OSPlatform, Architecture, RuntimeInformation},
    convert(value,type) {
      if (codes.has(value) && ['int','uint','long','ulong','short','ushort','byte','sbyte'].includes(simple(type)))
        return codes.get(value);
      if (Number.isInteger(value) && simple(type) === 'Architecture' && value >= 0 && value < architectureNames.length)
        return Architecture[architectureNames[value]];
    },
  };
}
