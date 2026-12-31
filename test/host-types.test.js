import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter, isReference, createRectangularArray, arrayDimensions } from '../src/index.js';

test('unknown plain objects cannot match arbitrary host types', async () => {
  const script=await new CSharpInterpreter({globals:{Items:[{Name:'a'},{Name:'b'}]}}).createAsync(`
    using System.Linq;
    class Probe {
      public bool Check() => Items[0] is Sensor && Items[0] is Pump;
      public int Count() => Items.OfType<Pump>().Count();
      public object Cast() => Items[0] as Sensor;
      string Select(Sensor value) => "sensor";
      string Select(object value) => "object";
      public string Describe() => Select(Items[0]);
    }`);
  assert.equal(script.invoke('Check'),false);
  assert.equal(script.invoke('Count'),0);
  assert.equal(script.invoke('Cast'),null);
  assert.equal(script.invoke('Describe'),'object');
});

test('host type allowlists select interfaces, casts, LINQ and overloads by identity', async () => {
  const a={Name:'a'}, b={Name:'b'}, other={Name:'a'};
  const hostTypes=new WeakMap([[a,['Sensor','IDevice']],[b,['Pump','IDevice']]]);
  const engine=new CSharpInterpreter({globals:{Items:[a,b,other]},hostTypes});
  const script=await engine.createAsync(`
    using System.Linq;
    class Probe {
      string Kind(Sensor x) => "sensor";
      string Kind(IDevice x) => "device";
      string Kind(object x) => "object";
      public string Describe() => Kind(Items[0]) + Kind(Items[1]) + Kind(Items[2]);
      public bool Check() => Items[0] is Sensor s && s.Name == "a" && Items[1] is not Sensor;
      public int Count() => Items.OfType<IDevice>().Count();
      public object Cast() => Items[1] as Pump;
    }`);
  assert.equal(script.invoke('Check'),true);
  assert.equal(script.invoke('Cast'),b);
  assert.equal(script.invoke('Count'),2);
  assert.equal(script.invoke('Describe'),'sensordeviceobject');
});

test('explicit and implicit conversions are scoped to a registered wrapper',()=>{
  const boxed={Value:7}, modes=[];
  const hostConversions = new WeakMap([[boxed,(type,mode)=>{
    if (type !== 'int') return;
    modes.push(mode);
    return boxed.Value;
  }]]);
  const script=new CSharpInterpreter({hostConversions,globals:{Sensor:{Value:boxed}}}).create(`
    class Probe {
      int Direct() => (int)Sensor.Value;
      int Nested() => (int)Sensor.Value.Value;
      int Assigned() { int n = Sensor.Value; return n; }
      int Take(int n) => n;
      int Argument() => Take(Sensor.Value);
      int Returned() => Sensor.Value;
    }`);
  for (const name of ['Direct','Nested','Assigned','Argument','Returned'])
    assert.equal(script.invoke(name),7);
  assert.deepEqual(modes,['explicit','implicit','implicit','implicit']);
});

test('host method writes a zero-row matrix through a typed out parameter',()=>{
  const Store={Read(out) {
    assert.ok(isReference(out));
    assert.equal(out.type,'object[,]');
    const matrix=createRectangularArray('object',[0,4]);
    assert.deepEqual(arrayDimensions(matrix),[0,4]);
    out.set(matrix);
  }};
  const script=new CSharpInterpreter({globals:{Store}}).create(`
    Store.Read(out object[,] rows);
    return rows.GetLength(1);`);
  assert.equal(script.invoke('Main'),4);
});
