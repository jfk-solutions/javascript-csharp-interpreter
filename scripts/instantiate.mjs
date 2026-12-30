// Use only with trusted local projects. Creation runs initializers and constructors.
// No host capabilities are registered and no lifecycle methods are invoked.
import { readdir } from 'node:fs/promises';
import { readSource } from './source.mjs';
import { join, parse as parsePath } from 'node:path';
import { CSharpInterpreter } from '../src/index.js';
import { parse } from '../src/parser.js';

const root = process.env.OPTIX_DEMOS;
if (!root) throw new Error('Set OPTIX_DEMOS to the directory containing the unpacked demo projects.');
const files = (await readdir(root, {recursive:true}))
  .filter(path => /(?:^|[\\/])ProjectFiles[\\/]NetSolution[\\/].*\.cs$/i.test(path))
  .filter(path => !/[\\/](?:obj|bin)[\\/]/i.test(path))
  .sort();
if (!files.length) throw new Error('No ProjectFiles/NetSolution C# sources found in ' + root);

const interpreter = new CSharpInterpreter({write() {}});
const failures = new Map();
let created = 0;
for (const path of files) {
  const source = await readSource(join(root,path));
  const stem = parsePath(path).name;
  let className;
  try {
    const {classes} = parse(source);
    const type = classes.find(c => c.name === stem) ?? classes.find(c => c.kind === 'class') ?? classes[0];
    className = type.name;
    const instance = await interpreter.createAsync(source, className);
    instance.dispose();
    created++;
  } catch (error) {
    const cause = String(error);
    if (!failures.has(cause)) failures.set(cause, []);
    failures.get(cause).push(className ? path + ' (' + className + ')' : path);
  }
}
console.log('Created', created + '/' + files.length, 'instances without a host. No lifecycle calls were made.');
for (const [cause,paths] of failures) {
  console.log(paths.length, cause);
  for (const path of paths) console.log('  ' + path);
}
if (failures.size) process.exitCode = 1;
