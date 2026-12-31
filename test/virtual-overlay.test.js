import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { virtualFiles } from '../src/clr/virtual-files.js';

test('writes and directories are shared within one virtual session only', async t => {
  const snapshot = [['/work/old','old'],['/work/meta',{byteLength:1234}]];
  const engine = new CSharpInterpreter({
    virtualFiles:snapshot, virtualWorkingDirectory:'/work', virtualWritable:true
  });
  const source = `
    using System.IO;
    class App {
      string Write() {
        var dir = Directory.CreateDirectory("sub/log");
        Directory.CreateDirectory("./sub/log");
        File.WriteAllText(Path.Combine(dir.FullName,"event"),"hé");
        using var prior = File.OpenRead("old");
        File.WriteAllText("old","new");
        File.WriteAllText("meta","new");
        return dir.FullName + "/" + prior.ReadByte() + "/" + new FileInfo("sub/log/event").Length;
      }
      string Read() => File.ReadAllText("old") + "/" + new FileInfo("meta").Length + "/" +
        (Directory.Exists("sub") ? File.ReadAllText("sub/log/event") : "absent");
      int Count() => Directory.GetFiles(".", "*", SearchOption.AllDirectories).Length;
      void Empty() => File.WriteAllText("old",null);
    }`;
  const session = await engine.createSessionAsync(source);
  const other = await engine.createAsync(source);
  t.after(()=>session.dispose());
  t.after(()=>other.dispose());
  const first = session.create('App'), second = session.create('App');
  assert.equal(first.invoke('Write'),'/work/sub/log/111/3');
  assert.equal(second.invoke('Read'),'new/3/hé');
  assert.equal(second.invoke('Count'),3);
  first.invoke('Empty');
  assert.equal(second.invoke('Read'),'/3/hé');
  assert.equal(other.invoke('Read'),'old/1234/absent');
  assert.deepEqual(snapshot,[['/work/old','old'],['/work/meta',{byteLength:1234}]]);
});

test('overlay requires explicit opt-in and rejects invalid paths and file collisions',async t=>{
  const source = `
    using System;
    using System.IO;
    class App {
      string Apply(string path, bool directory) {
        try {
          if (directory) Directory.CreateDirectory(path);
          else File.WriteAllText(path,"x");
          return "ok";
        }
        catch (UnauthorizedAccessException) { return "denied"; }
        catch (DirectoryNotFoundException) { return "missing"; }
        catch (IOException) { return "conflict"; }
        catch (ArgumentException) { return "invalid"; }
      }
    }`;
  const entries = [['/file','original'],['/dir/']];
  const app = await new CSharpInterpreter({virtualFiles:entries,virtualWritable:true}).createAsync(source);
  const locked = await new CSharpInterpreter({virtualFiles:entries}).createAsync(source);
  t.after(()=>app.dispose());
  t.after(()=>locked.dispose());
  assert.equal(locked.invoke('Apply','new',true),'denied');
  assert.throws(()=>locked.invoke('Apply','new',false),/Unavailable member/);
  for (const [path,dir,expected] of [
    ['/dir',false,'denied'], ['/file/sub',true,'conflict'], ['/file',true,'conflict'],
    ['missing/file',false,'missing'], ['../x',true,'denied'], ['../x',false,'denied'],
    ['',true,'invalid'], [null,false,'invalid'], ['/dir/y',false,'ok']
  ]) assert.equal(app.invoke('Apply',path,dir),expected);
});

test('overlay limits reject partial writes and disposal prevents new virtual entries',()=>{
  let budget = 100;
  const controller = new AbortController();
  const {File,Directory} = virtualFiles([['old','original']],{
    virtualWritable:true, signal:controller.signal, tick(){ if (--budget < 0) throw new RangeError('budget'); }
  });
  assert.throws(()=>File.WriteAllText('old','é'.repeat(524289)),/budget/);
  budget = 20000;
  assert.throws(()=>File.WriteAllText('old','é'.repeat(524289)),/too large/);
  assert.equal(File.ReadAllText('old'),'original');
  assert.throws(()=>File.WriteAllText('new',{toString(){assert.fail('coercion');}}),/Expected/);
  assert.equal(File.Exists('new'),false);
  budget = 3;
  assert.throws(()=>Directory.CreateDirectory('a/b/c/d'),/budget/);
  assert.equal(Directory.Exists('a'),false);
  controller.abort();
  assert.throws(()=>Directory.CreateDirectory('new'),/disposed/i);
  assert.throws(()=>File.WriteAllText('old','changed'),/disposed/i);
});

test('active overlay quota counts replacements once and fails before publishing names',()=>{
  const {File,Directory} = virtualFiles([],{virtualWritable:true});
  const chunk = 'x'.repeat(1048576);
  for (let i=0;i<16;i++) File.WriteAllText('entry'+i,chunk);
  File.WriteAllText('entry0',chunk);
  assert.throws(()=>File.WriteAllText('overflow','a'),/write limit/);
  assert.equal(Directory.GetFiles('/').length,16);
  assert.equal(File.Exists('overflow'),false);
  File.WriteAllText('entry0','');
  File.WriteAllText('overflow','a');
  assert.equal(File.ReadAllText('overflow'),'a');
});
