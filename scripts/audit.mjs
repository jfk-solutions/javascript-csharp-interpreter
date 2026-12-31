// Opt-in syntax audit. This never instantiates a script or imports host objects.
import { readdir } from 'node:fs/promises';
import { readSource } from './source.mjs';
import { join } from 'node:path';
import { parse } from '@jfk-solutions/javascript-csharp-interpreter/parser';

const root = process.env.OPTIX_DEMOS;
if (!root) throw new Error('Set OPTIX_DEMOS to the directory containing the unpacked demo projects.');
const inventory = process.argv.includes('--inventory');
const solutions = process.argv.includes('--together') ? new Map() : null;
const groups = new Map();
function count(group, name) {
  if (!groups.has(group)) groups.set(group, new Map());
  const counts = groups.get(group);
  counts.set(name, (counts.get(name) ?? 0) + 1);
}

// These are syntactic occurrences, not resolved method signatures. A name can
// refer to either a project variable or a type. Skip duplicate AST aliases.
function inspect(unit) {
  for (const directive of unit.usings) count('Imports', directive.name);
  const seen = new WeakSet();
  const pending = [unit];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (node.kind === 'new') count('Constructions', node.name || '(inferred)');
    if (node.kind === 'member' && node.target?.kind === 'name')
      count('Named receivers', node.target.name + '.' + node.name);
    if (node.kind === 'call' && node.callee.kind === 'member') count('Member calls', node.callee.name);
    for (const child of Object.values(node)) pending.push(child);
  }
}

const files = (await readdir(root, {recursive:true}))
  .filter(path => /(?:^|[\\/])ProjectFiles[\\/]NetSolution[\\/].*\.cs$/i.test(path))
  .filter(path => !/[\\/](?:obj|bin)[\\/]/i.test(path))
  .sort();
if (!files.length) throw new Error('No ProjectFiles/NetSolution C# sources found in ' + root);
const projects = new Map();
let parsed = 0;
for (const path of files) {
  const project = path.split(/[\\/]/)[0];
  if (!projects.has(project)) projects.set(project, {ok:0, total:0});
  const stats = projects.get(project);
  stats.total++;
  const source = await readSource(join(root,path));
  if (solutions) {
    const key = path.split(/[\\/]ProjectFiles[\\/]NetSolution[\\/]/i)[0];
    if (!solutions.has(key)) solutions.set(key,[]);
    solutions.get(key).push({path,source});
  }
  let unit;
  try {
    unit = parse(source);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const offset = error.message.match(/ at offset (\d+)$/)?.[1];
    const lines = offset && source.slice(0,Number(offset)).split(/\r\n?|\n/);
    const location = lines ? ':' + lines.length + ':' + (lines.at(-1).length + 1) : '';
    console.error(path + location, error.message);
    continue;
  }
  stats.ok++;
  parsed++;
  if (inventory) inspect(unit);
}
for (const [project, stats] of projects) console.log(project, stats.ok + '/' + stats.total);
console.log('Parsed', parsed + '/' + files.length, 'files. Execution was not tested.');
if (solutions) {
  let ok = 0;
  for (const [name,input] of solutions) {
    try { parse(input); ok++; }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      console.error(name,error.message);
      process.exitCode = 1;
    }
  }
  console.log('Parsed', ok + '/' + solutions.size, 'projects as separate compilations.');
}
for (const [group,counts] of groups) {
  console.log('\n' + group);
  for (const [name,n] of [...counts].sort(([a,x],[b,y]) => y-x || a.localeCompare(b)))
    console.log(String(n).padStart(6), name);
}
if (parsed !== files.length) process.exitCode = 1;
