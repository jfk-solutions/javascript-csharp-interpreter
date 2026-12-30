import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CSharpInterpreter } from '../src/index.js';

// Use original project sources without distributing vendor code. No device,
// network, filesystem or other application capabilities are given to scripts.
const root = process.env.OPTIX_DEMOS;
const options = {skip: root ? false : 'Set OPTIX_DEMOS to the unpacked demo root'};

async function demo(t, project, file, className = file, harness = '') {
  const path = join(root,project,'ProjectFiles','NetSolution',file + '.cs');
  const source = await readFile(path,'utf8');
  const script = await new CSharpInterpreter().createAsync(source + '\n' + harness,className);
  t.after(() => script.dispose());
  return script;
}

test('FeaturesDemo2 MQTT messages round-trip through the nested JSON type',options,async t => {
  const script = await demo(t,'FeaturesDemo2','MqttChatLogic','Harness',
    'class Harness { public string RoundTrip(string input) => ' +
    'MqttChatLogic.FeaturesDemo2MqttMessage.Deserialize(input).Serialize(); }');
  const input = {Sender:'Tester',Content:'Line 1\n"Line 2"',Timestamp:'2025/03/04 05:06:07'};
  const roundTrip = data => JSON.parse(script.invoke('RoundTrip',JSON.stringify(data)));
  assert.deepEqual(roundTrip(input),input);
  assert.deepEqual(roundTrip({...input,Timestamp:undefined}),{...input,Timestamp:'0001/01/01 00:00:00'});
});

test('FeaturesDemo2 translation helpers replace all line breaks',options,async t => {
  const script = await demo(t,'FeaturesDemo2','ImportAndExportTranslations');
  const text = 'first\nsecond\nthird';
  const encoded = script.invoke('ReplaceNewLineWithSymbol',text);
  assert.equal(encoded,'first\\nsecond\\nthird');
  assert.equal(script.invoke('ReplaceSymbolWithNewLine',encoded),text);
});

test('Badge reader demo formats status codes and builds byte arrays in memory',options,async t => {
  const script = await demo(t,'Optix_Sample_BadgeReaderEtherNetIP','ReaderBehavior','PcProxEipClient');
  assert.equal(script.invoke('CipStatusText',0),'Success');
  assert.equal(script.invoke('CipStatusText',0xfa),'General status 0xFA');
  assert.deepEqual(script.invoke('BuildEPath',1,2,0),[0x20,1,0x24,2]);
  assert.deepEqual(script.invoke('BuildEPath',0x1234,2,0x100),[0x21,0,0x34,0x12,0x24,2,0x31,0,0,1]);
});
