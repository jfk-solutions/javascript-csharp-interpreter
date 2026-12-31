import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { virtualFiles } from '../examples/virtual-files.js';

test('virtual file globals expose a read-only snapshot and immediate children', async () => {
  const entries = new Map([['/data/a.txt','first'],['data/log/b.txt','second'],['/data/empty','']]);
  const globals = virtualFiles(entries);
  entries.clear();
  const engine = new CSharpInterpreter({globals});
  const instance = await engine.createAsync(`
    using System.IO;
    class Probe {
      string Read() {
        var path = Path.Combine("/data","log","b.txt");
        var dir = Path.GetDirectoryName(path);
        if (!Directory.Exists(dir) || !File.Exists(path) || File.Exists(dir)) return "missing";
        return dir + "|" + Path.GetFileName(path) + "|" + Path.GetExtension(path) + "|" + File.ReadAllText(path);
      }
      string[] List() {
        var names = Directory.GetFiles("/data");
        names[0] = "changed";
        return Directory.GetFiles("/data");
      }
      string[] Children() => Directory.GetDirectories("data");
      string Open(string path) => File.ReadAllText(path);
      void Write() => File.WriteAllText("x","blocked");
    }`,'Probe');
  assert.equal(instance.invoke('Read'),'/data/log|b.txt|.txt|second');
  assert.deepEqual(instance.invoke('List'),['/data/a.txt','/data/empty']);
  assert.deepEqual(instance.invoke('Children'),['/data/log']);
  assert.equal(instance.invoke('Open','data\\log\\..\\a.txt'),'first');
  assert.equal(instance.invoke('Open','data/empty'),'');
  assert.throws(()=>instance.invoke('Open','../../data/a.txt'),/virtual root/);
  assert.throws(()=>instance.invoke('Open','/unlisted'),/not found/);
  assert.throws(()=>instance.invoke('Write'),/Unavailable member/);
  instance.dispose();
});

test('virtual file access requires explicit globals and rejects conflicting entries', async () => {
  const instance = await new CSharpInterpreter().createAsync(
    'using System.IO; class Probe { bool Run() => File.Exists("sample"); }','Probe');
  assert.throws(()=>instance.invoke('Run'),/File/);
  instance.dispose();
  assert.throws(()=>virtualFiles([['a',''],['a/b','']]),/used as directory/);
  assert.throws(()=>virtualFiles([['a',''],['.\\a','']]),/Duplicate/);
});
