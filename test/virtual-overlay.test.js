import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { virtualFiles } from '../src/clr/virtual-files.js';
import { deferred } from '../src/clr/sequence.js';

test('virtual File.Create flushes exact bytes and never exposes a memory buffer',async t=>{
  const instance = await new CSharpInterpreter({virtualFiles:[['/a','old']],virtualWritable:true}).createAsync(`
    using System.IO;
    class Test {
      string Run() {
        using (var file = File.Create("a")) {
          if (file is not FileStream || !file.CanWrite || File.ReadAllText("a")!="") return "bad";
          file.WriteByte(255);
          file.WriteByte(1);
          file.Flush();
          File.Copy("a","b");
          file.Position = 1;
          file.WriteByte(3);
        }
        File.Move("b","c");
        var saved = File.ReadAllBytes("a");
        File.WriteAllBytes("d",saved);
        saved[0] = 0;
        using (var writer = new StreamWriter(File.Create("text"))) writer.Write("über");
        return $"{File.ReadAllBytes("d")[0]}/{File.ReadAllBytes("d")[1]}/{File.ReadAllBytes("c")[1]}/{File.ReadAllText("text")}";
      }
    }`,'Test');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'255/3/1/über');
});

test('virtual file operations enforce permissions, quotas, traversal and stale-handle checks',()=>{
  const entries = [['/a','ab'],['/private',{byteLength:32}],['/b','abc']];
  const read = virtualFiles(entries);
  for (const action of [()=>read.File.Create('a'),()=>read.File.Copy('a','c'),()=>read.File.Move('a','c'),
    ()=>read.File.WriteAllBytes('a',[1]),()=>read.File.Delete('a'),()=>read.Directory.Delete('/',true)])
    assert.throws(action,error=>error.value.Name==='UnauthorizedAccessException');
  const {File} = virtualFiles(entries,{virtualWritable:true});
  for (const target of ['../b','missing/b','b','/']) assert.throws(()=>File.Move('a',target));
  assert.throws(()=>File.Copy('private','a',true),/not provided/);
  assert.throws(()=>File.Move('private','b',true),/not provided/);
  assert.throws(()=>File.WriteAllBytes('b',new Array(1048577)),/too large/);
  const forged = Object.defineProperty([],0,{get(){assert.fail('getter');}});
  assert.throws(()=>File.WriteAllBytes('a',forged),/Expected/);
  assert.equal(File.ReadAllText('a'),'ab');
  assert.equal(File.ReadAllText('b'),'abc');
  File.Copy('a','b',true);
  assert.equal(File.ReadAllText('b'),'ab');
  const handle = File.Create('existing');
  assert.equal(handle.GetBuffer,undefined);
  handle.WriteByte(65);
  File.Delete('existing');
  assert.throws(()=>handle.Close(),/replaced/);
  assert.equal(File.Exists('existing'),false);
  File.WriteAllBytes('binary',[0xff,0,0xfe]);
  File.AppendAllText('binary','ü');
  assert.deepEqual([...File.ReadAllBytes('binary')],[255,0,254,195,188]);
});

test('recursive directory removal validates the whole virtual subtree before publishing',()=>{
  let remaining = Infinity;
  const {File,Directory} = virtualFiles([['/in/a','1'],['/in/sub/b','2'],['/work/'],['/keep/data/']],{
    virtualWritable:true,virtualWorkingDirectory:'/work',virtualPathAliases:{data:'/keep/data'},
    tick(){ if (--remaining<0) throw new RangeError('budget'); }
  });
  for (const path of ['/','/work','data','/keep']) assert.throws(()=>Directory.Delete(path,true),/root/);
  assert.throws(()=>Directory.Delete('/in'),/not empty/);
  remaining = 3;
  assert.throws(()=>Directory.Delete('/in',true),/budget/);
  remaining = Infinity;
  assert.equal(File.ReadAllText('/in/a'),'1');
  assert.equal(File.ReadAllText('/in/sub/b'),'2');
  Directory.Delete('/in',true);
  assert.equal(Directory.Exists('/in/sub'),false);
  assert.equal(File.Exists('/in/sub/b'),false);
  assert.deepEqual([...Directory.GetDirectories('/')],['/work','/keep']);
  Directory.CreateDirectory('/in');
  const lines = deferred(function*(){ Directory.Delete('/in'); yield 'changed'; });
  assert.throws(()=>File.WriteAllLines('/in/b',lines),/destination changed/);
  assert.equal(File.Exists('/in/b'),false);
  assert.equal(Directory.Exists('/in'),false);
});

test('virtual transfers publish committed changes and isolate existing handles and sessions',async t=>{
  const engine = new CSharpInterpreter({virtualFiles:[['/work/a.txt','first'],['/out/']],
    virtualWorkingDirectory:'/work',virtualPathAliases:{data:'/work'},virtualWritable:true});
  const source = `
    using System.IO;
    class Test {
      string events = "";
      void Moved(object sender, RenamedEventArgs e) {
        if (File.Exists(e.OldFullPath) || File.ReadAllText(e.FullPath)!="second") events += "bad";
        events += e.OldName + ">" + e.Name + ";";
      }
      string Read() => File.ReadAllText("a.txt");
      string Run() {
        using var watch = new FileSystemWatcher("/work", "*.txt");
        watch.Created += (s,e) => events += "+" + e.Name + ";";
        watch.Changed += (s,e) => events += "=" + e.Name + ";";
        watch.Deleted += (s,e) => events += "-" + e.Name + ";";
        watch.Renamed += Moved;
        watch.EnableRaisingEvents = true;
        using var old = File.OpenText("a.txt");
        File.Copy("data/a.txt","b.txt");
        File.WriteAllText("a.txt","second");
        try { File.Move("a.txt","b.txt"); } catch (IOException) { events += "blocked;"; }
        File.Move("a.txt","b.txt",true);
        File.Move("b.txt","temp.bin");
        File.Move("temp.bin","/out/b.txt");
        File.Move("/out/b.txt","back.txt");
        File.Move("back.txt","/out/done.txt");
        File.Copy("/out/done.txt","last.txt");
        File.Delete("last.txt");
        File.Delete("last.txt");
        return events + old.ReadToEnd() + "/" + Directory.GetFiles(".").Length;
      }
    }`;
  const a = await engine.createAsync(source,'Test'), b = await engine.createAsync(source,'Test');
  t.after(()=>{ a.dispose(); b.dispose(); });
  assert.equal(a.invoke('Run'),'+b.txt;=a.txt;blocked;a.txt>b.txt;b.txt>temp.bin;+back.txt;-back.txt;+last.txt;-last.txt;first/0');
  assert.equal(b.invoke('Read'),'first');
});

test('virtual line and append operations preserve newline settings, old streams and watcher visibility',async t=>{
  const instance = await new CSharpInterpreter({
    virtualFiles:[['/work/']],virtualWorkingDirectory:'/work',virtualWritable:true,
    environment:{platform:'Win32NT'}
  }).createAsync(`
    using System.IO;
    using System.Collections.Generic;
    using System.Linq;
    class App {
      string Run() {
        string events = "";
        using var watcher = new FileSystemWatcher("/work","*.txt");
        watcher.Created += (s,e) => events += "C" + File.ReadAllText(e.FullPath).Length + "/";
        watcher.Changed += (s,e) => events += "W" + File.ReadAllText(e.FullPath).Length + "/";
        watcher.EnableRaisingEvents = true;
        File.AppendAllText("a.txt","A");
        File.AppendAllText("a.txt",null);
        using var old = File.OpenRead("a.txt");
        File.AppendAllLines("a.txt",new List<string> { "B", null, "é" });
        File.AppendAllLines("a.txt",Array.Empty<string>());
        File.WriteAllLines("a.txt",File.ReadLines("a.txt").Where(s=>s.Length>0));
        if (old.Length != 1 || old.ReadByte() != 65) return "old stream";
        return events + File.ReadAllText("a.txt");
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'C1/W9/W7/AB\r\né\r\n');
});

test('virtual append requires readable contents and a writable tree',async t=>{
  const entries = [['/meta',{byteLength:123}],['/name'],['/text','x']];
  const source = `
    using System;
    using System.IO;
    class App {
      void Append(string path) => File.AppendAllText(path,"more");
      void More(string path) => File.AppendAllLines(path,new[] {"new"});
      void Write(string path) => File.WriteAllLines(path,new string[] {"x",null,"y"});
      string Read(string path) => File.ReadAllText(path);
      long Length(string path) => new FileInfo(path).Length;
    }`;
  const app = await new CSharpInterpreter({virtualFiles:entries,virtualWritable:true}).createAsync(source);
  const locked = await new CSharpInterpreter({virtualFiles:entries}).createAsync(source);
  t.after(()=>app.dispose());
  t.after(()=>locked.dispose());
  for (const method of ['Append','More','Write'])
    assert.throws(()=>locked.invoke(method,'text'),/Unavailable member/);
  for (const method of ['Append','More']) for (const path of ['meta','name'])
    assert.throws(()=>app.invoke(method,path),e=>e.value?.Name==='UnauthorizedAccessException');
  assert.equal(app.invoke('Length','meta'),123);
  app.invoke('Write','text');
  app.invoke('More','text');
  app.invoke('Append','text');
  assert.equal(app.invoke('Read','text'),'x\n\ny\nnew\nmore');
  assert.equal(locked.invoke('Read','text'),'x');
  assert.deepEqual(entries,[['/meta',{byteLength:123}],['/name'],['/text','x']]);
});

test('line writes do not coerce host data or publish partially validated contents',()=>{
  const changes = [];
  let budget = 10000;
  const {File} = virtualFiles([['a','safe']],{
    virtualWritable:true, notify:(...event)=>changes.push(event),
    tick(){ if (--budget<0) throw new RangeError('budget'); }
  });
  const trap = {toString(){assert.fail('coercion');},*[Symbol.iterator](){assert.fail('iteration');}};
  const accessor = Object.defineProperty(['first'],1,{get(){assert.fail('getter');}});
  for (const value of [trap,[trap],accessor])
    assert.throws(()=>File.WriteAllLines('a',value),TypeError);
  assert.throws(()=>File.AppendAllText('a',trap),TypeError);
  assert.throws(()=>File.AppendAllLines('a',['é'.repeat(524286)]),/too large/);
  assert.throws(()=>File.WriteAllLines('b',null),e=>e.value?.Name==='ArgumentNullException');
  budget = 3;
  assert.throws(()=>File.AppendAllLines('b',['a','b','c','d']),/budget/);
  assert.equal(File.Exists('b'),false);
  assert.equal(File.ReadAllText('a'),'safe');
  assert.deepEqual(changes,[]);
  budget = 100;
  File.AppendAllLines('b',[]);
  File.AppendAllText('b',null);
  File.WriteAllLines('a',[]);
  assert.equal(File.ReadAllText('a'),'');
  assert.equal(File.ReadAllText('b'),'');
  assert.deepEqual(changes,[['/b','Created'],['/a','Changed']]);
});

test('virtual watcher raises synchronous typed events only for new files and changed text',async t=>{
  const instance = await new CSharpInterpreter({
    virtualFiles:[['/work/'],['/other/']],virtualWritable:true
  }).createAsync(`
    using System.IO;
    class App {
      FileSystemWatcher watcher;
      string events = "";
      void Created(object sender, FileSystemEventArgs e) {
        if (sender != watcher || e.ChangeType != WatcherChangeTypes.Created) events += "bad";
        events += "C:" + e.Name + ":" + e.FullPath + ":" + File.ReadAllText(e.FullPath) + "|";
      }
      void Changed(object sender, FileSystemEventArgs e) {
        if (sender != watcher || e.ChangeType != WatcherChangeTypes.Changed) events += "bad";
        events += "W:" + e.Name + ":" + e.FullPath + ":" + File.ReadAllText(e.FullPath) + "|";
      }
      string Run() {
        watcher = new FileSystemWatcher("/work","*.txt");
        watcher.Created += Created;
        watcher.Changed += Changed;
        if (watcher.EnableRaisingEvents || watcher.IncludeSubdirectories) return "defaults";
        File.WriteAllText("/work/off.txt","off");
        watcher.EnableRaisingEvents = true;
        File.WriteAllText("/other/a.txt","outside");
        File.WriteAllText("/work/a.bin","excluded");
        File.WriteAllText("/work/a.txt","first");
        if (events != "C:a.txt:/work/a.txt:first|") return "out of order " + events;
        File.WriteAllText("/work/a.txt","first");
        File.WriteAllText("/work/a.txt","second");
        watcher.Changed -= Changed;
        File.WriteAllText("/work/a.txt","third");
        watcher.Created -= Created;
        File.WriteAllText("/work/b.txt","ignored");
        watcher.Dispose();
        return events;
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'C:a.txt:/work/a.txt:first|W:a.txt:/work/a.txt:second|');
});

test('virtual watcher follows changed filters, paths and subdirectory scope until disposed',async t=>{
  const instance = await new CSharpInterpreter({
    virtualFiles:[['/work/sub/'],['/workspace/'],['/other/']],virtualWritable:true
  }).createAsync(`
    using System.IO;
    class App {
      string Run() {
        var watcher = new FileSystemWatcher();
        watcher.Path = "/work";
        watcher.Filter = "?.txt";
        if (watcher.Path != "/work" || watcher.Filter != "?.txt") return "settings";
        string names = "";
        watcher.Created += (s,e) => names += e.Name + "|";
        watcher.EnableRaisingEvents = true;
        File.WriteAllText("/work/sub/a.txt","not recursive");
        watcher.IncludeSubdirectories = true;
        File.WriteAllText("/workspace/b.txt","different path");
        File.WriteAllText("/work/sub/ab.txt","too long");
        File.WriteAllText("/work/sub/c.txt","nested");
        watcher.Filter = "*.log";
        File.WriteAllText("/work/d.txt","different filter");
        File.WriteAllText("/work/e.log","accepted");
        watcher.Path = "/other";
        File.WriteAllText("/work/f.log","old path");
        File.WriteAllText("/other/g.log","new path");
        watcher.EnableRaisingEvents = false;
        File.WriteAllText("/other/h.log","disabled");
        watcher.EnableRaisingEvents = true;
        watcher.Dispose();
        File.WriteAllText("/other/i.log","disposed");
        return names;
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'sub/c.txt|e.log|g.log|');
});

test('virtual watcher observes sibling scripts in its own session only',async t=>{
  const engine = new CSharpInterpreter({virtualFiles:[['/dir/']],virtualWritable:true});
  const source = `
    using System.IO;
    class Observer {
      FileSystemWatcher watcher;
      int count;
      void Start() {
        watcher = new FileSystemWatcher("/dir");
        watcher.Created += (s,e) => count++;
        watcher.EnableRaisingEvents = true;
      }
      int Count() => count;
    }
    class Writer { void Write() => File.WriteAllText("/dir/event.txt","data"); }
  `;
  const session = await engine.createSessionAsync(source);
  const other = await engine.createAsync(source,'Writer');
  t.after(()=>session.dispose());
  t.after(()=>other.dispose());
  const observer = session.create('Observer');
  observer.invoke('Start');
  other.invoke('Write');
  assert.equal(observer.invoke('Count'),0);
  session.create('Writer').invoke('Write');
  assert.equal(observer.invoke('Count'),1);
});

test('virtual watcher requires a mount and observes only successful edits under its resolved alias',async t=>{
  const source = `
    using System.IO;
    class App {
      int Run() {
        using var watcher = new FileSystemWatcher();
        watcher.Path = Path.GetDirectoryName("%DATA%/item");
        watcher.Filter = Path.GetFileName("%DATA%/item");
        int changes = 0;
        watcher.Changed += (sender, e) => changes++;
        watcher.EnableRaisingEvents = true;
        try { File.WriteAllText("%DATA%/absent/item","x"); }
        catch (DirectoryNotFoundException) {}
        File.WriteAllText("%DATA%/item","x");
        File.WriteAllText("/data/item","x");
        File.WriteAllText("/data/item","y");
        return changes;
      }
    }`;
  const absent = await new CSharpInterpreter().createAsync(source);
  const mounted = await new CSharpInterpreter({virtualFiles:[['/data/item','x']],
    virtualPathAliases:{'%DATA%':'/data'},virtualWritable:true}).createAsync(source);
  t.after(()=>absent.dispose());
  t.after(()=>mounted.dispose());
  assert.throws(()=>absent.invoke('Run'),/Unavailable class.*FileSystemWatcher/);
  assert.equal(mounted.invoke('Run'),1);
});

test('nested watcher writes share the invocation depth limit and unwind after exceptions',async t=>{
  const instance = await new CSharpInterpreter({virtualFiles:[['/reports/']],virtualWritable:true,maxDepth:12})
    .createAsync(`
      using System.IO;
      class Report {
        int calls;
        void Write() => File.WriteAllText("/reports/status.txt", (++calls).ToString());
        void Loop() {
          using var watcher = new FileSystemWatcher("/reports", "*.txt");
          watcher.Created += (s,e) => Write();
          watcher.Changed += (s,e) => Write();
          watcher.EnableRaisingEvents = true;
          Write();
        }
        bool Recover() {
          int before = calls;
          Write();
          return before > 1 && calls == before + 1;
        }
      }`);
  t.after(()=>instance.dispose());
  assert.throws(()=>instance.invoke('Loop'),/depth limit/);
  assert.equal(instance.invoke('Recover'),true);
});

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
