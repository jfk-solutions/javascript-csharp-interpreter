import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const guide = readFileSync(new URL('../docs/custom-providers.md',import.meta.url),'utf8');
const examples = [...guide.matchAll(/^```js\r?\n([\s\S]*?)^```/gm)].map(match=>match[1]);
const outputs = ['Field notes','0\n1\nPublished\n0','Status: ready','Hello, Ada','42','17'];

test('the custom provider guide contains six runnable ES modules',()=>{
  assert.equal(examples.length,outputs.length);
});

for (const [index,input] of examples.entries()) {
  test('offline provider guide example '+(index+1),()=>{
    const result = execFileSync(process.execPath,['--input-type=module','-'],{
      input,cwd:fileURLToPath(new URL('../',import.meta.url)),encoding:'utf8',timeout:15000
    });
    assert.equal(result.trim().replaceAll('\r\n','\n'),outputs[index]);
  });
}
