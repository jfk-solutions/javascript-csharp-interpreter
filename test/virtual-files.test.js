import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { virtualFiles } from '../examples/virtual-files.js';
import { virtualFiles as snapshot } from '../src/clr/virtual-files.js';

test('virtual path utilities generate names without creating files',async t=>{
  const instance = await new CSharpInterpreter({virtualFiles:[]}).createAsync(`
    using System.IO;
    class App {
      string Run() {
        var name = Path.GetRandomFileName();
        if (File.Exists(name) || !Path.HasExtension(name)) return "bad";
        return name + "/" + Path.ChangeExtension("data.v1/a.tmp","csv");
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.match(instance.invoke('Run'),/^[a-z0-5]{8}\.[a-z0-5]{3}\/data\.v1\/a\.csv$/);
});

test('virtual drives enumerate only explicit mounts and resolve roots against the same file tree',async t=>{
  const mount = ['/share/','Network'];
  const engine = new CSharpInterpreter({
    virtualFiles:[['/share/a.txt','mounted'],['/private/']],
    virtualDrives:[['/','Fixed'],mount].values(),
    virtualWorkingDirectory:'/private'
  });
  mount[1] = 'Removable';
  const app = await engine.createAsync(`
    using System.IO;
    class Probe {
      string Browse() {
        var drives = DriveInfo.GetDrives();
        if (drives.Length != 2 || drives[0].DriveType != DriveType.Fixed) return "unexpected";
        drives[1] = null;
        foreach (var drive in DriveInfo.GetDrives()) {
          if (drive.DriveType != DriveType.Network || !drive.IsReady) continue;
          var copy = new DriveInfo(drive.RootDirectory.FullName);
          if (!(copy is DriveInfo) || !(copy.RootDirectory is DirectoryInfo)) return "untyped";
          return copy.Name + ":" + copy.RootDirectory.GetFiles()[0].Name;
        }
        return "missing";
      }
      bool Missing() {
        try { new DriveInfo("/private"); }
        catch (DirectoryNotFoundException) { return true; }
        return false;
      }
      DriveInfo Root() => new DriveInfo("/");
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Browse'),'/share:a.txt');
  assert.equal(app.invoke('Missing'),true);
  const root = app.invoke('Root');
  assert.equal(root.IsReady,true);
  assert.throws(()=>{root.Name = '/other';},TypeError);
  app.dispose();
  assert.equal(root.IsReady,false);
});

test('drive metadata is opt-in and rejected for duplicate, missing or invalid roots',async t=>{
  const source = `using System.IO; class App {
    int Count() => DriveInfo.GetDrives().Length;
    int Network() => (int)DriveType.Network;
  }`;
  const create = virtualDrives=>new CSharpInterpreter({virtualFiles:[['/data/']],virtualDrives}).createAsync(source);
  assert.throws(()=>new CSharpInterpreter({virtualDrives:[]}),/virtualFiles/);
  const disabled = await create();
  t.after(()=>disabled.dispose());
  assert.equal(disabled.invoke('Network'),4);
  assert.throws(()=>disabled.invoke('Count'),/Unavailable member: DriveInfo/);
  const empty = await create([]);
  t.after(()=>empty.dispose());
  assert.equal(empty.invoke('Count'),0);
  await assert.rejects(async()=>create([['/data','Fixed'],['/data/','Network']]),/Duplicate/);
  await assert.rejects(async()=>create([['/missing','Fixed']]),/mounted directory/);
  await assert.rejects(async()=>create([['data','Fixed']]),/absolute/);
  await assert.rejects(async()=>create([['/data','toString']]),/DriveType/);
});

test('drive enumeration charges each mount to the execution budget',async t=>{
  const paths = Array.from({length:40},(_,i)=>'/drive'+i+'/');
  const app = await new CSharpInterpreter({
    maxSteps:25,virtualFiles:paths.map(path=>[path]),virtualDrives:paths.map(path=>[path,'Fixed'])
  }).createAsync('using System.IO; class App { int Count()=>DriveInfo.GetDrives().Length; }');
  t.after(()=>app.dispose());
  assert.throws(()=>app.invoke('Count'),/step limit/i);
});

test('virtual directory searches include typed infos, lazy variants and fully qualified options',async t=>{
  const instance = await new CSharpInterpreter({
    virtualFiles:[['/fonts/a.ttf'],['/fonts/b.ttf'],['/fonts/sub/c.ttf'],['/fonts/sub/deep/d.ttf'],['/fonts/empty/']],
    virtualWorkingDirectory:'/fonts'
  }).createAsync(`
    using System;
    using System.IO;
    using System.Linq;
    class App {
      string[] Find() => Directory.GetFiles(".","*.ttf", System.IO.SearchOption.AllDirectories);
      string[] Top() => Directory.GetFileSystemEntries(".", "*", SearchOption.TopDirectoryOnly);
      string[] Dirs() => Directory.EnumerateDirectories(".","d*",SearchOption.AllDirectories).ToArray();
      string[] Entries() => Directory.EnumerateFileSystemEntries(".","?.ttf",SearchOption.AllDirectories).ToArray();
      int Info() {
        var root = new DirectoryInfo(".");
        var all = root.EnumerateFileSystemInfos("*",SearchOption.AllDirectories);
        foreach (var item in all) if (!(item is FileSystemInfo)) return -1;
        if (!(root.EnumerateFiles().First() is FileInfo)) return -2;
        if (!(root.EnumerateDirectories().First() is DirectoryInfo)) return -3;
        return all.Count();
      }
      string Failure(string path,string pattern,SearchOption option) {
        try { Directory.EnumerateFiles(path,pattern,option); }
        catch (DirectoryNotFoundException) { return "missing"; }
        catch (ArgumentNullException) { return "null"; }
        catch (ArgumentOutOfRangeException) { return "option"; }
        catch (ArgumentException) { return "invalid"; }
        catch (UnauthorizedAccessException) { return "outside"; }
        return "ok";
      }
      object Cursor() => Directory.EnumerateFiles(".").GetEnumerator();
    }`);
  t.after(()=>instance.dispose());
  const all = ['/fonts/a.ttf','/fonts/b.ttf','/fonts/sub/c.ttf','/fonts/sub/deep/d.ttf'];
  assert.deepEqual(instance.invoke('Find'),all);
  assert.deepEqual(instance.invoke('Entries'),all);
  assert.deepEqual(instance.invoke('Top'),['/fonts/sub','/fonts/empty','/fonts/a.ttf','/fonts/b.ttf']);
  assert.deepEqual(instance.invoke('Dirs'),['/fonts/sub/deep']);
  assert.equal(instance.invoke('Info'),7);
  for (const [path,pattern,option,expected] of [
    ['missing','*.ttf',1,'missing'], ['a.ttf','*',0,'missing'], [null,'*',0,'null'],
    ['','*',0,'invalid'], ['.',null,0,'null'], ['.','../*',1,'invalid'], ['.','*',3,'option'],
    ['../..','*',1,'outside'], ['empty','*',0,'ok']
  ]) assert.equal(instance.invoke('Failure',path,pattern,option),expected);
  const cursor = instance.invoke('Cursor');
  assert.equal(cursor.MoveNext(),true);
  instance.dispose();
  assert.throws(()=>cursor.MoveNext(),/not found|disposed/i);
});

test('lazy virtual directory searches stop before unused children and charge wildcard scans',async t=>{
  const paths = Array.from({length:300},(_,i)=>['/data/file'+i+'.txt']);
  const app = await new CSharpInterpreter({virtualFiles:paths,maxSteps:100}).createAsync(`
    using System.IO;
    class App {
      string First() {
        foreach (var file in Directory.EnumerateFiles("/data","*.txt",SearchOption.AllDirectories)) return file;
        return "empty";
      }
      int All() => Directory.GetFiles("/data","*.txt",SearchOption.AllDirectories).Length;
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('First'),'/data/file0.txt');
  assert.throws(()=>app.invoke('All'),/step limit/i);
});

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

test('OpenRead and ReadAllBytes expose independent UTF-8 views of mounted content',async t=>{
  const instance = await new CSharpInterpreter({
    virtualFiles:[['work/item','ä🚀'],['work/empty',''],['work/hidden']],
    virtualWorkingDirectory:'/work'
  }).createAsync(`
    using System;
    using System.IO;
    class Probe {
      string Run() {
        using Stream first = File.OpenRead("item");
        using var second = new FileInfo("./item").OpenRead();
        var copy = File.ReadAllBytes("/work/item");
        if (copy.GetType() != typeof(byte[]) || first.CanWrite || !(first is FileStream)) return "unsafe";
        copy[0] = 0;
        if (first.ReadByte() != 195 || second.Position != 0) return "shared state";
        using var reader = new StreamReader(second);
        return reader.ReadToEnd() + ":" + Convert.ToHexString(File.ReadAllBytes("item"));
      }
      byte[] Bytes(string path) => File.ReadAllBytes(path);
      Stream Open(string path) => File.OpenRead(path);
      Stream Info(string path) => new FileInfo(path).OpenRead();
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'ä🚀:C3A4F09F9A80');
  assert.deepEqual(instance.invoke('Bytes','empty'),[]);
  const handle = instance.invoke('Open','empty');
  assert.equal(handle.ReadByte(),-1);
  assert.equal(handle.Name,'/work/empty');
  assert.equal(handle.GetBuffer,undefined);
  assert.equal(handle.CanWrite,false);
  assert.throws(()=>handle.WriteByte(1),/writing/);
  for (const method of ['Bytes','Open','Info']) {
    assert.throws(()=>instance.invoke(method,'hidden'),/content was not provided/);
    assert.throws(()=>instance.invoke(method,'missing'),/not found/);
    assert.throws(()=>instance.invoke(method,'../../item'),/virtual root/);
  }
  instance.dispose();
  assert.equal(handle.CanRead,false);
});

test('StreamReader paths and OpenText APIs share virtual resolution but own independent handles',async t=>{
  const instance = await new CSharpInterpreter({
    virtualFiles:[['work/message','head\r\nΩ'],['work/empty','']],
    virtualWorkingDirectory:'/work'
  }).createAsync(`
    using System.IO;
    using System.Text;
    class Probe {
      string Read() {
        using var a = new StreamReader("./message",Encoding.UTF8);
        using var b = File.OpenText("/work/message");
        using var c = new FileInfo("message").OpenText();
        if (a.BaseStream.CanWrite || !(a.BaseStream is FileStream)) return "unsafe";
        var first = a.ReadLine();
        return first + ":" + b.ReadLine() + ":" + a.ReadToEnd() + ":" + c.ReadToEnd();
      }
      Stream Handle(string path) {
        using var reader = new System.IO.StreamReader(path,true);
        return reader.BaseStream;
      }
      bool Empty() => new StreamReader("empty").EndOfStream;
      string FromStream() {
        using var reader = new StreamReader(new MemoryStream(Encoding.UTF8.GetBytes("local")));
        return reader.ReadToEnd();
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Read'),'head:head:Ω:head\r\nΩ');
  assert.equal(instance.invoke('Empty'),true);
  assert.equal(instance.invoke('FromStream'),'local');
  const handle = instance.invoke('Handle','message');
  assert.equal(handle.Name,'/work/message');
  assert.equal(handle.CanRead,false);
});

test('ReadAllText and ReadAllLines detect a single BOM on mounted and extracted bytes',async t=>{
  const cases = [
    ['utf8',Uint8Array.of(0xef,0xbb,0xbf,0xc3,0xa4,10,0x42),'ä\nB'],
    ['le',Uint8Array.of(0xff,0xfe,0xe4,0,10,0,0x42,0),'ä\nB'],
    ['be',Uint8Array.of(0xfe,0xff,0,0xe4,0,10,0,0x42),'ä\nB'],
    ['double',Uint8Array.of(0xff,0xfe,0xff,0xfe,65,0),'\uFEFFA'],
    ['plain',Uint8Array.of(0xc3,0xa4),'ä'],
    ['string','\uFEFFä','ä']
  ];
  const app = await new CSharpInterpreter({virtualWritable:true,
    virtualFiles:cases.map(([name,bytes])=>[name,bytes])}).createAsync(`
      using System.IO;
      using System.IO.Compression;
      class Probe {
        void RoundTrip(string[] paths) {
          using (var z = ZipFile.Open("files.zip",ZipArchiveMode.Update))
            foreach (var path in paths) z.CreateEntryFromFile(path,path);
          ZipFile.ExtractToDirectory("files.zip","out");
        }
        string Text(string path) => File.ReadAllText(path);
        string Lines(string path) => string.Join("\\n",File.ReadAllLines(path));
        string Stream(string path) {
          using var reader = new StreamReader(path);
          return reader.ReadToEnd();
        }
        byte[] Bytes(string path) => File.ReadAllBytes(path);
      }`,'Probe');
  t.after(()=>app.dispose());
  app.invoke('RoundTrip',cases.map(([name])=>name));
  for (const [name,data,expected] of cases) for (const path of [name,'out/'+name]) {
    for (const method of ['Text','Stream','Lines']) assert.equal(app.invoke(method,path),expected,path);
    const bytes = typeof data==='string' ? new TextEncoder().encode(data) : data;
    assert.deepEqual(app.invoke('Bytes',path),[...bytes]);
  }
});

test('path reader encoding and BOM options operate on the mounted UTF-8 bytes',async t=>{
  const instance = await new CSharpInterpreter({virtualFiles:[['bom','\uFEFFé'],['plain','é']]}).createAsync(`
    using System.IO;
    using System.Text;
    class Probe {
      string Read(string path, bool detect) {
        using var reader = new StreamReader(path,Encoding.Latin1,detect,128);
        var text = reader.ReadToEnd();
        return reader.CurrentEncoding.WebName + ":" + text;
      }
      object BadSize() => new StreamReader("plain",Encoding.UTF8,true,0);
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Read','bom',true),'utf-8:é');
  assert.equal(instance.invoke('Read','bom',false),'iso-8859-1:\u00ef\u00bb\u00bf\u00c3\u00a9');
  assert.equal(instance.invoke('Read','plain',true),'iso-8859-1:\u00c3\u00a9');
  assert.throws(()=>instance.invoke('BadSize'),/Invalid buffer size/);
});

test('virtual reader paths never grant writes, host coercion or unmounted content access',async t=>{
  let touched = false;
  const fake = {
    toString(){ touched=true; return 'ok'; },
    get GetString(){ touched=true; return ()=>''; }
  };
  const instance = await new CSharpInterpreter({virtualFiles:[['ok','safe'],['hidden']],globals:{Fake:fake}}).createAsync(`
    using System.IO;
    class Probe {
      object Reader(object path) => new StreamReader(path);
      object Open(string path) => File.OpenText(path);
      object Info(string path) => new FileInfo(path).OpenText();
      object InvalidEncoding() => new StreamReader("ok",Fake);
      object Writer() => new StreamWriter("ok");
    }`,'Probe');
  t.after(()=>instance.dispose());
  for (const method of ['Reader','Open','Info']) {
    assert.throws(()=>instance.invoke(method,'hidden'),/content was not provided/);
    assert.throws(()=>instance.invoke(method,'missing'),/Virtual file not found/);
    assert.throws(()=>instance.invoke(method,'../ok'),/virtual root/);
  }
  assert.throws(()=>instance.invoke('Reader',fake),/local MemoryStream/);
  assert.throws(()=>instance.invoke('InvalidEncoding'),/Expected encoding/);
  assert.throws(()=>instance.invoke('Writer'),/local MemoryStream/);
  assert.equal(touched,false);
});

test('virtual lines handle CRLF, LF, CR and empty content and enumerate independently',async t=>{
  const app = await new CSharpInterpreter({virtualFiles:[
    ['data','one\r\n\ntwo\rthree\n'],['empty',''],['unknown']
  ]}).createAsync(`
    using System.IO;
    using System.Linq;
    class Probe {
      string[] All(string path) => File.ReadAllLines(path);
      int Count(string path) {
        var lines = File.ReadLines(path);
        return lines.Count() + lines.Count();
      }
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.deepEqual(app.invoke('All','data'),['one','','two','three']);
  assert.equal(app.invoke('Count','data'),8);
  assert.deepEqual(app.invoke('All','empty'),[]);
  assert.equal(app.invoke('Count','empty'),0);
  for (const method of ['All','Count'])
    assert.throws(()=>app.invoke(method,'unknown'),/content was not provided/);
});

test('virtual reads enforce byte and step limits and reject host coercion and unmounted paths',async t=>{
  let touched = false;
  const {File} = snapshot([['large','ä'.repeat(524289)],['small','abc']]);
  const fake = {toString(){touched=true; return 'small';}};
  for (const method of ['OpenRead','ReadAllBytes','ReadLines','ReadAllLines']) {
    assert.throws(()=>File[method](fake),/virtual path/);
    assert.throws(()=>File[method]('unmounted.txt'),/not found/);
  }
  assert.equal(touched,false);
  assert.throws(()=>File.ReadAllBytes('large'),/limit/i);
  assert.throws(()=>File.OpenRead('large'),/limit/i);
  const stream = File.OpenRead('small');
  assert.equal(stream.ReadByte(),97);
  stream.Dispose();
  const app = await new CSharpInterpreter({maxSteps:50,virtualFiles:[['data','a'.repeat(100)]]}).createAsync(`
    using System.IO;
    class Probe {
      byte[] Bytes() => File.ReadAllBytes("data");
      string[] Lines() => File.ReadAllLines("data");
    }`,'Probe');
  t.after(()=>app.dispose());
  for (const method of ['Bytes','Lines']) assert.throws(()=>app.invoke(method),/limit/i);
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

test('virtual path aliases resolve to one mounted tree for streams and directory APIs',async t=>{
  const entry = ['/%DATA%/reports/a.txt','Aä'];
  const aliases = {'%DATA%':'/%DATA%'};
  const engine = new CSharpInterpreter({
    virtualFiles:[entry,['/%DATA%/reports/sub/b.txt','B'],['/other/reports/a.txt','other']],
    virtualWorkingDirectory:'/%DATA%',virtualPathAliases:aliases
  });
  // Later mutations must not redirect either session or alter the mounted text.
  entry[1] = 'changed';
  aliases['%DATA%'] = '/other';
  aliases['%NEW%'] = '/%DATA%';
  const source = `
    using System.IO;
    using System.Linq;
    class Probe {
      string Read(string dir) {
        var path = Path.Combine(dir,"a.txt");
        using var file = new FileStream(path,FileMode.Open,FileAccess.Read);
        using var reader = new StreamReader(file);
        if (file.Name != Path.GetFullPath(path) || file.Name != new FileInfo(path).FullName) return "name";
        if (!File.Exists(path) || File.ReadAllText(path) != reader.ReadToEnd()) return "read";
        return file.Name + "=" + File.ReadAllText(path);
      }
      string[] List(string dir) => Directory.GetFiles(dir,"*.txt",SearchOption.AllDirectories);
      string[] Enumerate(string dir) => Directory.EnumerateFiles(dir,"*.txt",SearchOption.AllDirectories).ToArray();
      bool Check(string dir) {
        var info = new DirectoryInfo(dir);
        return Directory.GetCurrentDirectory() == "/%DATA%" && Directory.Exists(dir) && info.Exists
          && info.FullName == "/%DATA%/reports" && info.Parent.FullName == "/%DATA%"
          && Directory.GetDirectories(dir).Length == 1
          && Directory.EnumerateDirectories(dir).Single() == "/%DATA%/reports/sub"
          && info.GetFiles().Length == 1 && info.GetDirectories().Length == 1
          && info.GetFileSystemInfos().Length == 2 && Directory.GetFileSystemEntries(dir).Length == 2;
      }
      bool Exists(string dir) => Directory.Exists(dir);
    }`;
  for (let i=0;i<2;i++) {
    const app = await engine.createAsync(source,'Probe');
    t.after(()=>app.dispose());
    const expected = ['/%DATA%/reports/a.txt','/%DATA%/reports/sub/b.txt'];
    for (const dir of ['reports','/%DATA%/reports','%DATA%/reports','%DATA%\\reports']) {
      assert.equal(app.invoke('Read',dir),'/%DATA%/reports/a.txt=Aä',dir);
      assert.deepEqual(app.invoke('List',dir),expected,dir);
      assert.deepEqual(app.invoke('Enumerate',dir),expected,dir);
      assert.equal(app.invoke('Check',dir),true,dir);
    }
    assert.deepEqual(app.invoke('List','%DATA%'),expected);
    assert.equal(app.invoke('Exists','%NEW%/reports'),false);
  }
});

test('only an explicitly configured leading path segment is an alias',async t=>{
  const options = {virtualWorkingDirectory:'/%DATA%',virtualFiles:[['/%DATA%/a.txt','mounted']]};
  const source = `using System.IO; class Probe {
    bool Has(string path) => File.Exists(path);
    bool Rooted(string path) => Path.IsPathRooted(path);
    string Resolve(string path) => Path.GetFullPath(path);
  }`;
  const app = await new CSharpInterpreter({...options,virtualPathAliases:{'%DATA%':'/%DATA%'}}).createAsync(source);
  const plain = await new CSharpInterpreter(options).createAsync(source);
  t.after(()=>app.dispose());
  t.after(()=>plain.dispose());
  assert.equal(app.invoke('Has','%DATA%/a.txt'),true);
  assert.equal(app.invoke('Rooted','%DATA%/a.txt'),false);
  assert.equal(app.invoke('Resolve','%DATA%/a.txt'),'/%DATA%/a.txt');
  assert.equal(app.invoke('Resolve','%DATA%/%DATA%/a.txt'),'/%DATA%/%DATA%/a.txt');
  for (const path of ['%data%/a.txt','%DATA%extra/a.txt','prefix%DATA%/a.txt','sub/%DATA%/a.txt']) {
    assert.equal(app.invoke('Has',path),false,path);
    assert.equal(app.invoke('Resolve',path),'/%DATA%/'+path,path);
  }
  assert.equal(plain.invoke('Has','a.txt'),true);
  assert.equal(plain.invoke('Has','/%DATA%/a.txt'),true);
  assert.equal(plain.invoke('Has','%DATA%/a.txt'),false);
  assert.equal(plain.invoke('Resolve','%DATA%/a.txt'),'/%DATA%/%DATA%/a.txt');
});

test('absolute aliases share the canonical tree and match normalized whole path segments',async t=>{
  const project = '/virtual/projects/P/ProjectFiles';
  const aliases = {
    [project+'//./']:'/%PROJECTDIR%/',
    '/virtual/projects/P':'/fallback',
    '%PROJECTDIR%':'/%PROJECTDIR%'
  };
  const engine = new CSharpInterpreter({
    virtualFiles:[['/%PROJECTDIR%/a.txt','mounted'],['/fallback/ProjectFilesExtra/a.txt','sibling']],
    virtualPathAliases:aliases,virtualWorkingDirectory:project,virtualWritable:true
  });
  aliases[project+'//./']='/fallback';
  const app = await engine.createAsync(`
    using System.IO;
    class Probe {
      string Resolve(string path) => Path.GetFullPath(path);
      string Read(string path) => File.ReadAllText(path);
      void Write(string path) => File.WriteAllText(path,"updated");
      bool Has(string path) => Directory.Exists(path);
      string[] List(string path) => Directory.GetFiles(path);
      string Inspect(string path) {
        var info = new FileInfo(path);
        using var stream = info.OpenRead();
        using var reader = new StreamReader(stream);
        return info.Directory.FullName + ":" + stream.Name + ":" + reader.ReadToEnd();
      }
    }`,'Probe');
  t.after(()=>app.dispose());
  for (const dir of [project, project.replaceAll('/','\\'), '/virtual//projects/./P/ProjectFiles/',
    '/virtual/projects/Q/../P/ProjectFiles', project+'/sub/..']) {
    assert.equal(app.invoke('Has',dir),true,dir);
    assert.equal(app.invoke('Resolve',dir),'/%PROJECTDIR%',dir);
    assert.deepEqual(app.invoke('List',dir),['/%PROJECTDIR%/a.txt'],dir);
  }
  assert.equal(app.invoke('Read',project+'Extra/a.txt'),'sibling');
  assert.equal(app.invoke('Resolve',project.toLowerCase()),project.toLowerCase());
  assert.equal(app.invoke('Resolve','/other'+project),'/other'+project);
  assert.equal(app.invoke('Resolve',project+'/../neighbor'),'/fallback/neighbor');
  assert.equal(app.invoke('Has',project+'/../../../../..'),false);
  assert.throws(()=>app.invoke('Write',project+'/../../../../../a.txt'));
  app.invoke('Write',project+'/a.txt');
  for (const path of ['a.txt','%PROJECTDIR%/a.txt','/%PROJECTDIR%/a.txt',project+'/a.txt'])
    assert.equal(app.invoke('Read',path),'updated',path);
  assert.equal(app.invoke('Inspect',project+'/a.txt'),'/%PROJECTDIR%:/%PROJECTDIR%/a.txt:updated');
});

test('alias targets and internal paths never expand through a second alias',async t=>{
  const app = await new CSharpInterpreter({
    virtualFiles:[['/one/f','1'],['/two/f','22']],
    virtualPathAliases:{'\\project':'/one','/one':'/two','/root':'/',relative:'/one'}
  }).createAsync(`
    using System.IO;
    class Probe {
      string Inspect(string path) {
        var file = new DirectoryInfo(path).GetFiles()[0];
        using var reader = file.OpenText();
        return file.FullName + ":" + reader.ReadToEnd();
      }
      string Read(string path) => File.ReadAllText(path);
    }`,'Probe');
  t.after(()=>app.dispose());
  for (const dir of ['/project','relative','/root/one']) {
    assert.equal(app.invoke('Read',dir+'/f'),'1');
    assert.equal(app.invoke('Inspect',dir),'/one/f:1');
  }
  assert.equal(app.invoke('Read','/one/f'),'22');
});

test('provider refresh and flush preserve canonical file keys beneath absolute aliases',async t=>{
  let content = 'before';
  const commits = [];
  const filesystem = {
    load:()=>[['/one/f',content],['/two/f','other']],
    commit:changes=>commits.push(...changes)
  };
  const app = await new CSharpInterpreter({
    providers:{filesystem},virtualPathAliases:{'/project/files':'/one','/one':'/two'}
  }).createAsync(`
    using System.IO;
    class Probe {
      string Read() => File.ReadAllText("/project/files/f");
      void Write() => File.WriteAllText("/project/files/f","saved");
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Read'),'before');
  content = 'after';
  assert.equal(await app.refreshFiles(),1);
  assert.equal(app.invoke('Read'),'after');
  app.invoke('Write');
  assert.equal(await app.flush(),1);
  assert.deepEqual(commits.map(change=>change.path),['/one/f']);
});

test('virtual aliases require data properties, valid prefixes and absolute mounted directories',async()=>{
  assert.throws(()=>new CSharpInterpreter({virtualPathAliases:{data:'/data'}}),/virtualFiles/);
  const configure = virtualPathAliases=>new CSharpInterpreter({virtualFiles:[['/data/file','content']],virtualPathAliases});
  let touched = false;
  for (const aliases of [
    {'':'/data'},{'.':'/data'},{'..':'/data'},{'x/y':'/data'},{'x\\y':'/data'},
    {'/':'/data'},{'/./':'/data'},{'/a/../b':'/data'},{'/a\0b':'/data'},
    {'/a/b':'/data','\\a\\b\\':'/data'},{'/a/b':'/data','/a//./b':'/data'},
    new Map(),{data:'relative'},{get data(){touched=true; return '/data';}}
  ]) assert.throws(()=>configure(aliases),TypeError);
  assert.equal(touched,false);
  for (const target of ['/absent','/data/file']) {
    const engine = configure({data:target});
    await assert.rejects(engine.createAsync('using System.IO; class Probe {}'),/directory not found/i);
  }
});

test('virtual byte length snapshots expose sizes through FileInfo without granting content access',async t=>{
  const metadata = {byteLength:12345};
  const engine = new CSharpInterpreter({virtualFiles:[
    ['/dir/file.bin',metadata],['/dir/empty.bin',{byteLength:0}],
    ['/dir/large.bin',{byteLength:4294967297}],['/dir/max.bin',{byteLength:Number.MAX_SAFE_INTEGER}]
  ]});
  metadata.byteLength = 1;
  const source = `
    using System;
    using System.IO;
    class Probe {
      long Length(string path) => new FileInfo(path).Length;
      long Listed(string name) {
        foreach (var file in new DirectoryInfo("/dir").GetFiles())
          if (file.Exists && file.Name == name && File.Exists(file.FullName)) return file.Length;
        return -1;
      }
      bool Denied(string path) {
        try { File.ReadAllText(path); return false; } catch (UnauthorizedAccessException) {}
        try { File.ReadAllBytes(path); return false; } catch (UnauthorizedAccessException) {}
        try { using var stream = new FileStream(path,FileMode.Open,FileAccess.Read); return false; }
        catch (UnauthorizedAccessException) {}
        try { using var input = new FileInfo(path).OpenRead(); return false; }
        catch (UnauthorizedAccessException) {}
        return true;
      }
    }`;
  for (let i=0;i<2;i++) {
    const app = await engine.createAsync(source);
    t.after(()=>app.dispose());
    for (const [file,size] of [['file.bin',12345],['empty.bin',0],['large.bin',4294967297],['max.bin',Number.MAX_SAFE_INTEGER]]) {
      const path = '/dir/'+file;
      assert.equal(app.invoke('Length',path),size,path);
      assert.equal(app.invoke('Listed',file),size,path);
      assert.equal(app.invoke('Denied',path),true,path);
    }
    metadata.byteLength = 2;
  }
});

test('virtual byte lengths reject invalid numbers and accessors without invoking user code',()=>{
  const configure = metadata=>new CSharpInterpreter({virtualFiles:[['/dir/file.bin',metadata]]});
  let touched = false;
  for (const byteLength of [-1,0.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'1',null,undefined])
    assert.throws(()=>configure({byteLength}),error=>error instanceof RangeError || error instanceof TypeError);
  assert.throws(()=>configure({get byteLength(){ touched=true; return 12345; }}),TypeError);
  assert.equal(touched,false);
});

test('standalone virtual files capture length metadata without allocating file contents',()=>{
  const metadata = {byteLength:4294967297};
  const {File,FileInfo} = snapshot([['/item',metadata]]);
  metadata.byteLength = 12;
  assert.equal(FileInfo('/item').Length,4294967297);
  assert.throws(()=>File.ReadAllText('/item'),/not provided/);
  assert.throws(()=>snapshot([['/folder/',metadata]]),/directories/);
  assert.throws(()=>snapshot([['/item',Object.create(metadata)]]),TypeError);
});

test('virtualWritable is an explicit boolean option requiring a virtual file tree when enabled',()=>{
  assert.equal(new CSharpInterpreter().virtualWritable,false);
  assert.equal(new CSharpInterpreter({virtualWritable:false}).virtualWritable,false);
  assert.equal(new CSharpInterpreter({virtualFiles:[],virtualWritable:true}).virtualWritable,true);
  assert.throws(()=>new CSharpInterpreter({virtualWritable:true}),/virtualFiles/);
  for (const virtualWritable of [null,1,'true',{}])
    assert.throws(()=>new CSharpInterpreter({virtualFiles:[],virtualWritable}),TypeError);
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
