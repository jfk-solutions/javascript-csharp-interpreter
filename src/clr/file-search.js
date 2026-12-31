// Match a single file name without compiling script data into a RegExp.
// Charge retries as well as successful steps to bound repeated wildcard work.
function matches(name,pattern,tick) {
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

export function searchFiles(directory,path,filter,args,project,tick) {
  const [pattern='*',option=0] = args;
  if (args.length>2 || typeof pattern!=='string' || /[\\/\0]/.test(pattern))
    throw new TypeError('Expected a file name search pattern');
  if (option!==0 && option!==1) throw new RangeError('Invalid search option');
  const pending = [path], results = [];
  for (const current of pending) {
    tick();
    const dir = directory(current);
    if (option===1) for (const sub of dir.directories) { tick(); pending.push(sub); }
    for (const key of filter ? [filter] : ['directories','files']) {
      for (const child of dir[key]) {
        tick();
        if (matches(child.slice(child.lastIndexOf('/')+1),pattern,tick))
          results.push(project(child,key==='directories'));
      }
    }
  }
  return results;
}
