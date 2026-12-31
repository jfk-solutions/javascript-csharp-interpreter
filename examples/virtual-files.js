import { virtualFiles as snapshot } from '../src/clr/virtual-files.js';

// For applications that register individual globals rather than System.IO.
export function virtualFiles(entries) {
  const { File, Path, Directory } = snapshot(entries);
  return { File, Path, Directory };
}
