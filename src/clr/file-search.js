import { Thrown, makeException } from '../runtime/errors.js';
import { deferred } from './sequence.js';

// Match a single file name without compiling script data into a RegExp.
// Charge retries as well as successful steps to bound repeated wildcard work.
export function matches(name,pattern,tick) {
  if (pattern==='*' || pattern==='*.*') return true;
  let i = 0, j = 0, star = -1, restart = 0;
  while (i < name.length) {
    tick();
    if (pattern[j]==='*') {
      star = j++;
      restart = i;
    } else if (pattern[j]==='?' || pattern[j]===name[i]) {
      i++;
      j++;
    } else if (star>=0) {
      j = star+1;
      i = ++restart;
    } else return false;
  }
  while (pattern[j]==='*') { tick(); j++; }
  return j===pattern.length;
}

export const SearchOption = Object.freeze({TopDirectoryOnly:0,AllDirectories:1});

export function searchFiles(directory,path,filter,args,project,tick,lazy = false) {
  const [pattern='*',option=0] = args;
  if (pattern == null)
    throw new Thrown(makeException('ArgumentNullException','Missing search pattern',null,'searchPattern'));
  if (args.length>2 || typeof pattern!=='string' || pattern.length>1048576 || /[\\/\0]/.test(pattern))
    throw new Thrown(makeException('ArgumentException','Expected a file name search pattern',null,'searchPattern'));
  if (option!==0 && option!==1)
    throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid search option',null,'searchOption'));
  // Fail at the call site for a missing root, but only traverse children
  // when requested. A repeated enumeration starts a fresh, budgeted walk.
  directory(path);
  const keys = filter ? [filter] : ['directories','files'];
  function* walk() {
    const pending = [path];
    for (const current of pending) {
      tick();
      const dir = directory(current);
      for (const key of keys) {
        for (const child of dir[key]) {
          tick();
          if (matches(child.slice(child.lastIndexOf('/')+1),pattern || '*',tick)) {
            yield project(child,key==='directories');
            // A host can retain and resume a cursor after disposing its tree.
            if (lazy) directory(current);
          }
        }
      }
      if (option===1) for (const sub of dir.directories) { tick(); pending.push(sub); }
    }
  }
  return lazy ? deferred(walk) : Array.from(walk());
}
