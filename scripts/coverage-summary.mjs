import { run } from 'node:test';
import { readdirSync } from 'node:fs';
import { basename } from 'node:path';

// Run the self-contained suites for the chart. Publish only aggregate counts.
const groups = {
  'Buffers & numerics': ['buffers','binary-primitives','spans','bit-operations','numeric-lowering','bytecode-double','double-expressions','linq-double','random-extended'],
  'Managed assemblies': ['managed','managed-body','managed-catalog','managed-decode','managed-globals','managed-heaps','managed-link','managed-math','managed-pe','managed-signatures','managed-tables','managed-verifier'],
  'Host providers': ['provider-examples','provider-browser','provider-changes','provider-clientwebsocket','provider-cooperative','provider-fetch','provider-memory','provider-mount','provider-node','provider-paths','provider-session','provider-tcp','provider-tcpclient','provider-websocket',
    'provider-buffered-console','provider-console','provider-console-keys','provider-console-output','provider-node-console','provider-refresh','provider-network-cleanup'],
  'Language syntax': ['lexer','parser','declarations','syntax','compilation','file-types','project'],
  'Script execution': ['bytecode-branches','conditional-results','null-operators','member-cache','source-bytecode','expressions','expression-render','nameof','objects','record-format','dispatch','statements','overloads','binding','partial-methods','parity','emit'],
  'Core runtime': ['sha256','system','dates','encoding','json','math','extras','regex','modules','globalization','metadata','text','uri','components','exceptions','interop','platform','ip-address','processes'],
  'Collections & LINQ': ['linq-callbacks','linq-defaults','linq-lambdas','linq-delegates','linq-captures','linq-capture-budget','linq-indexed','linq-extrema','linq-sums','arrays','collections','collections-decimal','collections-runtime','collections-namespaces','query','query-runtime'],
  'Async & host APIs': ['runtime-entry','api','async','async-exceptions','async-iterator','certificates','http','http-listener','locations','interpreter','host','host-types','host-reference','references','timers','network-information','session','sockets',
    'session-await','session-bindings','session-console','session-events','session-receivers','session-references','session-tasks','session-timers','session-watchers'],
  'Text & I/O': ['io-errors','xml','xml-serializer','virtual-files','virtual-overlay','compression','file-stream','memory-stream','stream-text','binary-reader','binary-writer']
};
const files = Object.values(groups).flat().map(name=>'test/'+name+'.test.js');
// The optional external demo suite is deliberately excluded from site builds.
const suites = new Set(files);
if (suites.size !== files.length) throw new Error('Duplicate coverage suite');
for (const name of readdirSync('test')) {
  if (name.endsWith('.test.js') && name !== 'demo.test.js' && !suites.has('test/'+name))
    throw new Error('Assign a coverage group to '+name);
}
const counts = Object.fromEntries(Object.keys(groups).map(label=>[label,0]));
for await (const event of run({files})) {
  if (event.type === 'test:fail') throw event.data.details.error;
  if (event.type !== 'test:pass' || event.data.skip || event.data.todo || event.data.details.type === 'suite') continue;
  const file = basename(event.data.file,'.test.js');
  const label = Object.keys(groups).find(key=>groups[key].includes(file));
  if (label) counts[label]++;
}
if (Object.values(counts).includes(0)) throw new Error('Empty test group');
console.log(JSON.stringify(counts));
