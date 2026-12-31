import test from 'node:test';
import assert from 'node:assert/strict';
import {renderExpression} from '../src/clr/expression-render.js';
import {ExpressionType as T} from '../src/clr/expression-types.js';

const constant = Value => ({NodeType:T.Constant,Value});
const create = (Name,Arguments=[],Members=null) => ({NodeType:T.New,Type:{Name},Arguments,Members});
const bind = (Name,Expression) => ({Member:{Name},Expression});
const init = (NewExpression,...Bindings) => ({NodeType:T.MemberInit,NewExpression,Bindings});

test('New renders positional arguments and constructor member mappings', () => {
  const arg = constant(5);
  assert.equal(renderExpression(create('Point')), 'new Point()');
  assert.equal(renderExpression(create('Row',[arg])), 'new Row(5)');
  assert.equal(renderExpression(create('Row',[arg],[{Name:'Id'}])), 'new Row(Id = 5)');
  const anonymous = create('<>f__AnonymousType0`2',[arg,constant('hey')],[{Name:'Id'},{Name:'Name'}]);
  assert.equal(renderExpression(anonymous), 'new <>f__AnonymousType0`2(Id = 5, Name = "hey")');
});

test('MemberInit retains the constructor and ordered assignments, including nested initializers', () => {
  const x = {NodeType:T.Parameter,Name:'x'};
  const sum = {NodeType:T.Add,Left:x,Right:constant(1)};
  const row = init(create('Row',[x]),bind('Id',sum),bind('Name',constant('x')));
  const lambda = {NodeType:T.Lambda,Parameters:[x],Body:row};
  assert.equal(renderExpression(lambda), 'x => new Row(x) {Id = (x + 1), Name = "x"}');
  const inner = init(create('Row',[x]),bind('Id',constant(42)));
  assert.equal(renderExpression(init(create('Row'),bind('Inner',inner))), 'new Row() {Inner = new Row(x) {Id = 42}}');
  assert.equal(renderExpression(init(create('Row'))), 'new Row() {}');
  assert.equal(renderExpression(init(create('<>f__AnonymousType1'))), 'new {}');
});

test('MemberInit shares parameter identity, evaluation budget and recursion limits with New', () => {
  const x = {NodeType:T.Parameter};
  const row = init(create('Row',[x]),bind('Id',x));
  let ticks = 0;
  assert.equal(renderExpression(row,()=>ticks++), 'new Row(Param_0) {Id = Param_0}');
  assert.equal(ticks,4);
  row.Bindings.push(bind('Inner',row));
  assert.throws(()=>renderExpression(row), /Expression rendering limit/);
});
