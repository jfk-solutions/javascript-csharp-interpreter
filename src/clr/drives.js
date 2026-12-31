import { Thrown, makeException } from '../runtime/errors.js';

export const DriveType = Object.freeze({
  Unknown:0, NoRootDirectory:1, Removable:2, Fixed:3, Network:4, CDRom:5, Ram:6
});

// A virtual drive labels an already mounted directory. It cannot grant access
// to additional files or infer roots from the host's storage configuration.
export function virtualDrives({virtualDrives,tag,tick = ()=>{},signal},{DirectoryInfo,Path}) {
  const roots = new Map();
  for (const [path,kind] of virtualDrives) {
    if (!Path.IsPathRooted(path) || !Object.hasOwn(DriveType,kind))
      throw new TypeError('Expected an absolute virtual drive root and DriveType name');
    const root = DirectoryInfo(path);
    if (!root.Exists) throw new TypeError('Virtual drive root must be a mounted directory');
    if (roots.has(root.FullName)) throw new TypeError('Duplicate virtual drive root');
    roots.set(root.FullName,DriveType[kind]);
  }
  signal?.addEventListener('abort',()=>roots.clear(),{once:true});

  function DriveInfo(path) {
    if (!Path.IsPathRooted(path))
      throw new Thrown(makeException('ArgumentException','Expected an absolute virtual drive path.'));
    const Name = Path.GetFullPath(path);
    if (!roots.has(Name))
      throw new Thrown(makeException('DirectoryNotFoundException','Virtual drive not found.'));
    const drive = {
      Name, DriveType:roots.get(Name), RootDirectory:DirectoryInfo(Name),
      get IsReady() { return roots.has(Name) && this.DriveType !== DriveType.NoRootDirectory; },
      ToString:()=>Name
    };
    tag?.(drive,'DriveInfo','System.IO.DriveInfo');
    return Object.freeze(drive);
  }
  function GetDrives() {
    const drives = [];
    for (const name of roots.keys()) {
      tick();
      drives.push(DriveInfo(name));
    }
    return Object.defineProperty(drives,Symbol.for('csharp.arrayType'),{value:'DriveInfo[]'});
  }
  return {DriveInfo,GetDrives};
}
