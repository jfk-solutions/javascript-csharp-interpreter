import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync,constants} from 'node:zlib';
import {CSharpInterpreter} from '../src/index.js';
import {inflate} from '../src/clr/compression/inflate.js';
import {writeZip,readZip} from '../src/clr/compression/zip-format.js';

// Produced with System.IO.Compression.ZipArchive and StreamWriter (UTF-8).
const fixture = ()=>Buffer.from('UEsDBBQAAAAIAI8+IV4gbf/wGgAAALgBAAAPAAAAbmVzdGVkL2ZpbGUudHh0SkksSbRSyEjNyclPGWVmDJlwAAAAAP//AwBQSwECFAAUAAAACACPPiFeIG3/8BoAAAC4AQAADwAAAAAAAAAAAAAAAAAAAAAAbmVzdGVkL2ZpbGUudHh0UEsFBgAAAAABAAEAPQAAAEcAAAAAAA==','base64');
const noop = ()=>{};

// Keep the raw filename identical in the local and central records.
function namedArchive(raw,flags=0) {
  const zip = Buffer.from(writeZip([{name:'x'.repeat(raw.length),content:Uint8Array.of(65)}],noop));
  const directory = zip.readUInt32LE(zip.length-6);
  zip.writeUInt16LE(flags,6);
  zip.writeUInt16LE(flags,directory+8);
  zip.set(raw,30);
  zip.set(raw,directory+46);
  return zip;
}

test('ZIP reads unflagged CP437 names and keeps UTF-8 decoding strict when flagged',()=>{
  const raw = Uint8Array.of(103,114,129,225,101,47,142,153,154,46,116,120,116);
  const legacy = namedArchive(raw);
  const entries = readZip(legacy,noop);
  assert.equal(entries[0].name,'grüße/ÄÖÜ.txt');
  assert.equal(readZip(writeZip(entries,noop),noop)[0].name,'grüße/ÄÖÜ.txt');
  assert.equal(readZip(namedArchive(Buffer.from('ä/Ω.txt')),noop)[0].name,'ä/Ω.txt');
  assert.throws(()=>readZip(namedArchive(raw,0x800),noop),SyntaxError);
  legacy[30] ^= 1;
  assert.throws(()=>readZip(legacy,noop),SyntaxError);
});

test('legacy ZIP names use the same virtual extraction and path safety checks',async t=>{
  const valid = namedArchive(Uint8Array.of(0x84,47,0x94));
  const invalid = namedArchive(Uint8Array.of(46,46,47,0x84));
  const app = await new CSharpInterpreter({virtualWritable:true,virtualFiles:[['ok.zip',valid],['bad.zip',invalid]]})
    .createAsync(`
      using System.IO;
      using System.IO.Compression;
      class App {
        string Extract() {
          ZipFile.ExtractToDirectory("ok.zip","out");
          return File.ReadAllText("out/ä/ö");
        }
        bool Reject() {
          try { ZipFile.ExtractToDirectory("bad.zip","unsafe"); }
          catch (IOException) { return !Directory.Exists("unsafe") && !File.Exists("ä"); }
          return false;
        }
      }`,'App');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Extract'),'A');
  assert.equal(app.invoke('Reject'),true);
});

test('DEFLATE reads stored, fixed and dynamic blocks with bounded output',()=>{
  const text = Buffer.from('abcdefghij'.repeat(10000)+'tail');
  for (const options of [{level:0},{strategy:constants.Z_FIXED},{level:9}]) {
    const raw = deflateRawSync(text,options);
    assert.deepEqual(inflate(raw,text.length,noop),new Uint8Array(text));
    assert.throws(()=>inflate(raw,text.length-1,noop),SyntaxError);
    assert.throws(()=>inflate(raw.subarray(0,-1),text.length,noop),SyntaxError);
  }
});

test('ZIP update and extraction share virtual bytes, aliases and relative paths across namespaces',async t=>{
  const data = fixture();
  const engine = new CSharpInterpreter({virtualWritable:true,virtualWorkingDirectory:'/work',
    virtualPathAliases:{root:'/work'},virtualFiles:[['/work/a.zip',data],['/work/bin',new Uint8Array([0,255,1])]]});
  data.fill(0);
  const app = await engine.createAsync(`
    using System.IO.Compression;
    using System.IO;
    using System;
    class App {
      public string Run() {
        using (var z = ZipFile.Open("root/a.zip",ZipArchiveMode.Update)) {
          z.CreateEntryFromFile("bin","sub/ä.bin");
        }
        ZipFile.ExtractToDirectory("a.zip","out");
        using var r = ZipFile.OpenRead("a.zip");
        return r.GetEntry("sub/ä.bin").FullName + "/" + File.ReadAllText("out/nested/file.txt").Length
          + "/" + Convert.ToHexString(File.ReadAllBytes("out/sub/ä.bin"));
      }
      public string Create() {
        using (var z = ZipFile.Open("new.zip",ZipArchiveMode.Update))
          z.CreateEntryFromFile("bin","b");
        ZipFile.ExtractToDirectory("new.zip","out");
        return Convert.ToHexString(File.ReadAllBytes("out/b"));
      }
    }`,'App');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'sub/ä.bin/440/00FF01');
  assert.equal(app.invoke('Create'),'00FF01');
});

test('ZIP reading is isolated from writes without the virtual overlay',async t=>{
  const source = `using System.IO.Compression; class App {
    public long Size() { using var z = ZipFile.OpenRead("a.zip"); return z.GetEntry("nested/file.txt").Length; }
    public void Extract() => ZipFile.ExtractToDirectory("a.zip","out");
    public void Create() { using var z = ZipFile.Open("a.zip",ZipArchiveMode.Update); }
  }`;
  const app = await new CSharpInterpreter({virtualFiles:[['a.zip',fixture()]]}).createAsync(source);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Size'),440);
  for (const name of ['Create','Extract']) assert.throws(()=>app.invoke(name),/permissions/);
  const empty = await new CSharpInterpreter().createAsync(source);
  t.after(()=>empty.dispose());
  assert.throws(()=>empty.invoke('Size'),/permissions/);
});

test('ZIP validates entry paths, collisions and CRC before extracting',async t=>{
  const content = new Uint8Array([3]);
  const archive = name=>writeZip([{name:'ok',content},{name,content}],noop);
  const broken = archive('b');
  broken[32] ^= 1;
  assert.throws(()=>readZip(broken,noop),SyntaxError);
  const bad = ['../escape','folder/../../escape','/root','C:/drive','..\\escape','ok','ok/nested','a//b'].map(archive);
  const bomb = fixture();
  bomb.writeUInt32LE(1048577,22);
  bomb.writeUInt32LE(1048577,bomb.indexOf('PK\u0001\u0002')+24);
  const entries = [...bad,broken,bomb].map((data,n)=>['/'+n,data]);
  const app = await new CSharpInterpreter({virtualWritable:true,virtualFiles:entries}).createAsync(`
    using System.IO;
    using System.IO.Compression;
    class App {
      bool Try(string path) {
        try { ZipFile.ExtractToDirectory(path,"out"); return false; }
        catch (InvalidDataException) {}
        catch (IOException) {}
        return !Directory.Exists("out") && !File.Exists("escape");
      }
    }`);
  t.after(()=>app.dispose());
  for (const [path] of entries) assert.equal(app.invoke('Try',path),true,path);
});

test('ZIP Entries is a live read-only view with stable identities even for repeated names',async t=>{
  const engine = new CSharpInterpreter({virtualWritable:true,
    virtualFiles:[['a.zip',fixture()],['bin',Uint8Array.of(42)]]});
  const app = await engine.createAsync(`
    using System;
    using System.Linq;
    using System.IO.Compression;
    using System.Collections.Generic;
    class App {
      public object[] Run() {
        using var z = ZipFile.Open("a.zip",ZipArchiveMode.Update);
        var view = z.Entries;
        int before = view.Count;
        var original = view[0];
        var added = z.CreateEntryFromFile("bin","extra");
        var duplicate = z.CreateEntryFromFile("bin","extra");
        IList<ZipArchiveEntry> list = view;
        int rejected = 0;
        try { list[0] = added; }
        catch (NotSupportedException) { rejected++; }
        try { list.Clear(); }
        catch (NotSupportedException) { rejected++; }
        return new object[] {before, view.Count, view.Count(), object.ReferenceEquals(view,z.Entries),
          object.ReferenceEquals(original,z.GetEntry("nested/file.txt")), object.ReferenceEquals(view[0],original),
          object.ReferenceEquals(added,z.GetEntry("extra")), object.ReferenceEquals(added,view[1]),
          object.ReferenceEquals(duplicate,view.Last()), view.IndexOf(duplicate), list.IsReadOnly, rejected};
      }
      public bool Read() {
        using var z = ZipFile.OpenRead("a.zip");
        return z.Entries.Count == 3 && object.ReferenceEquals(z.Entries[1],z.GetEntry("extra"));
      }
    }`,'App');
  t.after(()=>app.dispose());
  assert.deepEqual(app.invoke('Run'),[1,3,3,true,true,true,true,true,true,2,true,2]);
  assert.equal(app.invoke('Read'),true);
});
