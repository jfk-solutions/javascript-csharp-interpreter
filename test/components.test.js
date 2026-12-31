import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

async function create(t, source) {
  const script = await new CSharpInterpreter().createAsync(source);
  t.after(() => script.dispose());
  return script;
}

test('property change events preserve nullable property names and expose read-only args', async t => {
  const script = await create(t, `
    class Model {
      string Changed(string name) {
        var args = new System.ComponentModel.PropertyChangedEventArgs(name);
        return args is System.EventArgs ? args.PropertyName : "unexpected";
      }
      void Mutate() {
        var args = new System.ComponentModel.PropertyChangedEventArgs("Value");
        args.PropertyName = "Other";
      }
    }`);
  for (const value of ['Value', '', null]) assert.equal(script.invoke('Changed',value),value);
  assert.throws(() => script.invoke('Mutate'), /Read-only/);
});

test('invalid enum arguments are catchable by specific type and base exception', async t => {
  const script = await create(t, `
    using System;
    using System.ComponentModel;
    class Validator {
      string Specific() {
        try { throw new InvalidEnumArgumentException("Invalid selection"); }
        catch (InvalidEnumArgumentException ex) { return ex.Message; }
      }
      string General() {
        try { throw new InvalidEnumArgumentException("Invalid selection"); }
        catch (ArgumentException ex) { return ex.ToString(); }
      }
    }`);
  assert.equal(script.invoke('Specific'), 'Invalid selection');
  assert.equal(script.invoke('General'),
    'System.ComponentModel.InvalidEnumArgumentException: Invalid selection\n   at General()');
});

test('named drawing colors return signed ARGB and preserve bits on unsigned casts', async t => {
  const script = await create(t, `
    class Palette {
      int Black() => System.Drawing.Color.Black.ToArgb();
      int Yellow() => System.Drawing.Color.Yellow.ToArgb();
      uint Unsigned() => unchecked((uint)System.Drawing.Color.Yellow.ToArgb());
      bool IsColor() => System.Drawing.Color.Black is System.Drawing.Color;
    }`);
  assert.equal(script.invoke('Black'), -16777216);
  assert.equal(script.invoke('Yellow'), -256);
  assert.equal(script.invoke('Unsigned'), 0xffffff00);
  assert.equal(script.invoke('IsColor'), true);
});
