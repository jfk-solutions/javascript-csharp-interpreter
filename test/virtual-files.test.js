import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { virtualFiles } from '../examples/virtual-files.js';
import { virtualFiles as snapshot } from '../src/clr/virtual-files.js';

test('virtual searches match leaf names recursively and never leave the supplied tree',async t=>{
  const instance = await new CSharpInterpreter({virtualFiles:[
    ['/fonts/a.ttf'],['/fonts/sub/b.ttf'],['/fonts/sub/cc.ttf'],['/fonts/sub/c.TTF'],['/fonts/empty/']
  ]}).createAsync(`
    using System.IO;
    class App {
      string[] Find() => Directory.GetFiles("/fonts","*.ttf",SearchOption.AllDirectories);
      string[] Top() => Directory.GetFiles("/fonts","*.ttf");
      int Count() => new DirectoryInfo("/fonts").GetFiles("?.ttf",SearchOption.AllDirectories).Length;
      bool Missing() {
        try { Directory.GetFiles("/system/fonts","*",SearchOption.AllDirectories); }
        catch (DirectoryNotFoundException) { return true; }
        return false;
      }
    }`);
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Find'),['/fonts/a.ttf','/fonts/sub/b.ttf','/fonts/sub/cc.ttf']);
  assert.deepEqual(instance.invoke('Top'),['/fonts/a.ttf']);
  assert.equal(instance.invoke('Count'),2);
  assert.equal(instance.invoke('Missing'),true);
});

test('FileStream requires explicit content and read mode and has an independent cursor',async t=>{
  const instance = await new CSharpInterpreter({virtualFiles:[['/readme','hé'],['/name']]}).createAsync(`
    using System;
    using System.IO;
    class App {
      string Open(string path, bool write) {
        try {
          using var a = new FileStream(path,FileMode.Open,write ? FileAccess.Write : FileAccess.Read);
          using var b = new FileStream(path,FileMode.Open,FileAccess.Read);
          if (a.CanWrite || a is MemoryStream || !(a is Stream)) return "unsafe";
          a.ReadByte();
          using var reader = new StreamReader(b);
          return a.Name + ":" + a.Position + ":" + reader.ReadToEnd();
        }
        catch (FileNotFoundException) { return "missing"; }
        catch (UnauthorizedAccessException) { return "denied"; }
      }
      FileStream OpenHandle() => new FileStream("readme",FileMode.Open,FileAccess.Read);
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Open','readme',false),'/readme:1:hé');
  assert.equal(instance.invoke('Open','/name',false),'denied');
  assert.equal(instance.invoke('Open','/readme',true),'denied');
  assert.equal(instance.invoke('Open','/not-mounted',false),'missing');
  const handle = instance.invoke('OpenHandle');
  assert.equal(handle.ReadByte(),104);
  assert.equal(handle.CanWrite,false);
  assert.throws(()=>handle.WriteByte(9),/writing/);
  instance.dispose();
  assert.equal(handle.CanRead,false);
  assert.throws(()=>handle.ReadByte(),/closed stream/);
});

test('CreateDirectory returns mounted directories but cannot change a read-only tree',async t=>{
  const instance = await new CSharpInterpreter({virtualFiles:[['/dir/'],['/file']]}).createAsync(`
    using System;
    using System.IO;
    class App {
      string Ensure(string path) {
        try { return Directory.CreateDirectory(path).FullName; }
        catch (UnauthorizedAccessException e) { return e.Message; }
        catch (IOException) { return "file"; }
      }
      bool Exists(string path) => Directory.Exists(path);
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Ensure','dir'),'/dir');
  assert.equal(instance.invoke('Ensure','file'),'file');
  assert.match(instance.invoke('Ensure','new/sub'),/read-only/);
  assert.equal(instance.invoke('Exists','new'),false);
});

test('virtual working directories resolve script paths and expose empty directories',async t=>{
  const engine = new CSharpInterpreter({
    virtualFiles:[['work/inbox/'],['work/out/'],['work/readme','data'],['work/'],['/readme','root']],
    virtualWorkingDirectory:'/work/inbox/'
  });
  const source = `using System.IO;
    class App {
      string[] Run() => new[] { Directory.GetCurrentDirectory(), Path.GetFullPath("../out"),
        File.ReadAllText("../readme"), File.ReadAllText("/readme") };
      bool Empty() => new DirectoryInfo(".").GetFileSystemInfos().Length == 0
        && Directory.Exists("../out") && !File.Exists("../out");
      string Escape() => File.ReadAllText("../../../readme");
      object Info() => new DirectoryInfo("..");
    }`;
  const a = await engine.createAsync(source);
  const b = await engine.createAsync(source);
  t.after(()=>b.dispose());
  assert.deepEqual(a.invoke('Run'),['/work/inbox','/work/out','data','root']);
  assert.equal(a.invoke('Empty'),true);
  assert.throws(()=>a.invoke('Escape'),/virtual root/);
  const info = a.invoke('Info');
  a.dispose();
  assert.throws(()=>info.GetFiles(),/not found|disposed/i);
  assert.equal(b.invoke('Empty'),true);
  assert.throws(()=>new CSharpInterpreter({virtualWorkingDirectory:'/work'}),/virtualFiles/);
  assert.throws(()=>new CSharpInterpreter({virtualFiles:[],virtualWorkingDirectory:'work'}),/absolute/);
  assert.throws(()=>snapshot([['folder/','text']]),/directories/);
  assert.throws(()=>snapshot([['folder/'],['folder']]),/Duplicate/);
});

test('virtual name-only entries support browsing without granting access to contents', async () => {
  const entries = [['data/sub/a.txt'],['data/name.txt'],['data/.hidden','secret'],['data/known.txt','ä😀']];
  const engine = new CSharpInterpreter({virtualFiles:entries});
  const instance = await engine.createAsync(`
    using System.IO;
    using System.Linq;
    class Probe {
      string[] Names() {
        var root = new DirectoryInfo("/data");
        var items = root.GetFileSystemInfos();
        return items.Where(x => x is FileInfo && !x.Attributes.HasFlag(FileAttributes.Hidden))
            .Select(x => x.Name).ToArray();
      }
      bool Browse() {
        var dir = new DirectoryInfo(Path.Combine("data","sub"));
        var item = dir.GetFileSystemInfos()[0];
        return dir.Exists && dir.Parent.FullName == "/data" && dir.Parent is DirectoryInfo
          && dir.Attributes.HasFlag(FileAttributes.Directory) && !item.Attributes.HasFlag(FileAttributes.Directory)
          && item is FileSystemInfo && item is FileInfo && item.Exists && File.Exists(item.FullName)
          && Path.DirectorySeparatorChar == '/' && item.FullName == "/data/sub/a.txt"
          && Directory.GetParent(item.FullName).Name == "sub" && Directory.GetParent("/") == null;
      }
      string Info() {
        var file = new FileInfo("data/known.txt");
        return file.DirectoryName + "/" + Path.GetFileNameWithoutExtension(file.Name) + file.Extension + ":" + file.Length;
      }
      string Read(string path) => System.IO.File.ReadAllText(path);
      long Size(string path) => new FileInfo(path).Length;
    }`,'Probe');
  assert.deepEqual(instance.invoke('Names'),['name.txt','known.txt']);
  assert.equal(instance.invoke('Browse'),true);
  assert.equal(instance.invoke('Info'),'/data/known.txt:6');
  assert.equal(instance.invoke('Read','data/known.txt'),'ä😀');
  for (const method of ['Read','Size']) assert.throws(()=>instance.invoke(method,'data/name.txt'),/content was not provided/);
  instance.dispose();
});

test('snapshot rejects data accessors and charges listings against the execution budget', () => {
  let touched = false;
  const entry = Object.defineProperty(['a'],1,{get(){ touched=true; return 'never'; }});
  assert.throws(()=>snapshot([entry]),/file data/);
  assert.throws(()=>snapshot([['a',()=>{ touched=true; }]]),/file text/);
  assert.equal(touched,false);
  let remaining = 1;
  const {DirectoryInfo} = snapshot([['a'],['b']],{tick(){
    if (--remaining < 0) throw new RangeError('budget');
  }});
  const root = DirectoryInfo('/');
  assert.throws(()=>root.GetFileSystemInfos(),/budget/);
  assert.throws(()=>{root.Name = 'changed';},TypeError);
});

test('one-shot virtual entries are captured once and stay private to the configured engine', async () => {
  const pair = ['a.txt','initial'];
  const engine = new CSharpInterpreter({virtualFiles:[pair].values()});
  pair[1] = 'changed';
  const source = `using System.IO; class Probe {
    string Read() => File.ReadAllText(Path.Combine(Path.GetPathRoot("/data"),"a.txt"));
    bool Has() => Path.Exists("/a.txt");
  }`;
  for (let i=0;i<2;i++) {
    const instance = await engine.createAsync(source,'Probe');
    assert.equal(instance.invoke('Read'),'initial');
    assert.equal(instance.invoke('Has'),true);
    instance.dispose();
  }
  const other = await new CSharpInterpreter({virtualFiles:[]}).createAsync(source,'Probe');
  assert.equal(other.invoke('Has'),false);
  assert.throws(()=>other.invoke('Read'),/not found/);
  other.dispose();
});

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
