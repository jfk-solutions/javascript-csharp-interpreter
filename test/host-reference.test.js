import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter, createReference } from '../src/index.js';

const source = `
  namespace Demo {
    public class Factory {
      public string Pick(out WidgetId value) { value = Current; return "widget"; }
      public string Pick(out OtherId value) { value = Other; return "other"; }
      public string Pick(WidgetId value) => "by value";
      public WidgetId Swap(ref WidgetId value) {
        WidgetId old = value;
        value = Current;
        return old;
      }
      public Observer NewObserver() => new Observer();
    }
    public class Observer {
      public bool TryRead(out WidgetId value) { value = Current; return value is WidgetId; }
      public WidgetId Exchange(ref WidgetId value) {
        WidgetId old = value;
        value = Current;
        return old;
      }
    }
  }`;

function fixture(t) {
  // Deliberately use the same shape for all IDs. Identity determines the grant.
  const first = {id:1}, second = {id:1}, other = {id:1}, unknown = {id:1};
  const hostTypes = new WeakMap([
    [first,['WidgetId','IWidget']],[second,['WidgetId','IWidget']],[other,['OtherId']]
  ]);
  const globals = {Current:first,Other:other};
  const session = new CSharpInterpreter({hostTypes,globals}).createSession(source);
  t.after(()=>session.dispose());
  const entry = session.create('Demo.Factory');
  return {first,second,other,unknown,text:'WidgetId',number:123,globals,session,entry};
}

const widgetOut = (method,owner)=>owner==='Demo.Factory' &&
  method.parameters[0].modifier==='out' && method.parameters[0].type==='WidgetId';

test('invokeWhere preserves host identity through typed out and ref writeback',t=>{
  const {first,second,globals,entry} = fixture(t);
  const output = createReference('WidgetId');
  assert.throws(()=>output.get(),/Unassigned/);
  assert.equal(entry.invokeWhere('Pick',widgetOut,output),'widget');
  assert.equal(output.get(),first);
  const slot = createReference('WidgetId',output.get());
  globals.Current = second;
  assert.equal(entry.invokeWhere('Swap',()=>true,slot),first);
  assert.equal(slot.get(),second);
  assert.equal(output.get(),first);
});

test('the overload predicate runs again for each host reference and cannot redirect a blocked call',t=>{
  const {entry,other} = fixture(t);
  const allowed = createReference('OtherId');
  assert.equal(entry.invokeWhere('Pick',()=>true,allowed),'other');
  assert.equal(allowed.get(),other);
  const blocked = createReference('OtherId');
  assert.throws(()=>entry.invokeWhere('Pick',widgetOut,blocked),/argument|overload/i);
  assert.throws(()=>blocked.get(),/Unassigned/);
  const widget = createReference('WidgetId');
  assert.throws(()=>entry.invokeWhere('Pick',m=>!m.parameters[0].modifier,widget),/argument|overload/i);
  assert.throws(()=>entry.invokeWhere('Pick',()=>false,widget),/No approved/);
  assert.throws(()=>widget.get(),/Unassigned/);
});

test('ref parameters require the exact declared type and mode, even for an allowed interface',t=>{
  const {first,entry} = fixture(t);
  const slot = createReference('IWidget',first);
  assert.throws(()=>entry.invokeWhere('Swap',()=>true,slot),/argument|reference/i);
  assert.equal(slot.get(),first);
  const output = createReference('WidgetId');
  assert.throws(()=>entry.invokeWhere('Swap',()=>true,output),/argument|reference/i);
  assert.throws(()=>output.get(),/Unassigned/);
  const initialized = createReference('WidgetId',first);
  assert.throws(()=>entry.invokeWhere('Pick',widgetOut,initialized),/argument|reference/i);
  assert.equal(initialized.get(),first);
});

const invalidWidget = {name:'TypeError',message:/WidgetId/};
for (const [key,label] of [
  ['other','an OtherId'],['unknown','an unregistered object'],['text','a string'],['number','a number']
]) {
  test('hostTypes rejects '+label+' in a WidgetId ref before replacing its value',t=>{
    const data = fixture(t);
    const slot = createReference('WidgetId',data[key]);
    assert.throws(()=>data.entry.invokeWhere('Swap',()=>true,slot),invalidWidget);
    assert.equal(slot.get(),data[key]);
  });

  test('hostTypes rejects '+label+' on WidgetId out and ref writes without corrupting storage',t=>{
    const data = fixture(t);
    data.globals.Current = data[key];
    const output = createReference('WidgetId');
    assert.throws(()=>data.entry.invokeWhere('Pick',widgetOut,output),invalidWidget);
    assert.throws(()=>output.get(),/Unassigned/);
    const slot = createReference('WidgetId',data.first);
    assert.throws(()=>data.entry.invokeWhere('Swap',()=>true,slot),invalidWidget);
    assert.equal(slot.get(),data.first);
  });
}

test('explicit null is a valid ref value and differs from an unassigned out parameter',t=>{
  const {entry,first,globals} = fixture(t);
  const slot = createReference('WidgetId',null);
  assert.equal(entry.invokeWhere('Swap',()=>true,slot),null);
  assert.equal(slot.get(),first);
  globals.Current = null;
  assert.equal(entry.invokeWhere('Swap',()=>true,slot),first);
  assert.equal(slot.get(),null);
});

test('invokeOnWhere uses the receiver entry globals and validates references in shared sessions',t=>{
  const {entry,session,first,second,other} = fixture(t);
  const creator = session.createWithGlobals({Current:second},'Demo.Factory');
  const observer = creator.invoke('NewObserver');
  const output = createReference('WidgetId');
  const allow = (method,owner)=>owner==='Demo.Observer' && method.parameters[0].type==='WidgetId';
  assert.equal(entry.invokeOnWhere(observer,'TryRead',allow,output),true);
  assert.equal(output.get(),second);
  const slot = createReference('WidgetId',first);
  assert.throws(()=>entry.invokeOnWhere(observer,'Exchange',()=>false,slot),/No approved/);
  assert.equal(slot.get(),first);
  assert.equal(entry.invokeOnWhere(observer,'Exchange',allow,slot),first);
  assert.equal(slot.get(),second);
  const bad = createReference('WidgetId',other);
  assert.throws(()=>entry.invokeOnWhere(observer,'Exchange',allow,bad),invalidWidget);
  assert.equal(bad.get(),other);
});

test('without a hostTypes policy opaque application references still round-trip',t=>{
  const first = {}, second = {};
  const app = new CSharpInterpreter({globals:{Current:first}}).create(source,'Demo.Factory');
  t.after(()=>app.dispose());
  const output = createReference('WidgetId');
  assert.equal(app.invokeWhere('Pick',widgetOut,output),'widget');
  assert.equal(output.get(),first);
  const slot = createReference('WidgetId',second);
  assert.equal(app.invokeWhere('Swap',()=>true,slot),second);
  assert.equal(slot.get(),first);
});

test('a reused host slot is checked against the current session, even after its first session closes',t=>{
  const {first,second,entry,session} = fixture(t);
  const slot = createReference('WidgetId',second);
  assert.equal(entry.invokeWhere('Swap',()=>true,slot),second);
  session.dispose();
  assert.equal(slot.get(),first);
  const app = new CSharpInterpreter({
    hostTypes:new WeakMap([[second,['WidgetId']]]),globals:{Current:second}
  }).create(source,'Demo.Factory');
  t.after(()=>app.dispose());
  assert.throws(()=>app.invokeWhere('Swap',()=>true,slot),invalidWidget);
  assert.equal(slot.get(),first);
  slot.set(second);
  assert.equal(app.invokeWhere('Swap',()=>true,slot),second);
  assert.equal(slot.get(),second);
});
