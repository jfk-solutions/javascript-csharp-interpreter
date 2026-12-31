import { Thrown,makeException } from './errors.js';
import { makeTuple } from './tuples.js';

export const fromEnd = Symbol('from end');
export const range = Symbol('range');
const indices = new WeakSet(), ranges = new WeakSet();
export const isIndex = value=>indices.has(value);
export const isRange = value=>ranges.has(value);

export function rangeBounds(value) {
  if (ranges.has(value)) return [value.left,value.right];
}

export function fromEndIndex(value) {
  if (indices.has(value) && value.IsFromEnd) return value.Value;
}

export function startIndex(value) {
  if (indices.has(value) && !value.IsFromEnd) return value.Value;
}

function integer(value) {
  if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
    throw new TypeError('Expected an Int32 index');
  return value;
}

export function makeIndex(value = 0,from = false) {
  if (integer(value)<0)
    throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid range index',null,'value'));
  if (typeof from!=='boolean') throw new TypeError('Expected a boolean fromEnd flag');
  const index = {
    Value:value, IsFromEnd:from,
    GetOffset:length=>from ? (integer(length)-value)|0 : value,
    ToString:()=> (from ? '^' : '')+value,
    Equals:other=>indices.has(other) && other.Value===value && other.IsFromEnd===from
  };
  if (from) index[fromEnd] = value;
  indices.add(index);
  return Object.freeze(index);
}

export const Index = Object.freeze({
  Start:makeIndex(0),End:makeIndex(0,true),
  FromStart:value=>makeIndex(value),FromEnd:value=>makeIndex(value,true)
});

function asIndex(value) {
  return indices.has(value) ? value : makeIndex(value);
}

export function makeRange(left,right) {
  const Start = left==null ? Index.Start : asIndex(left);
  const End = !arguments.length ? Index.Start : right==null ? Index.End : asIndex(right);
  const result = {
    Start, End, [range]:true,
    // Preserve the numeric representation used by spans, arrays and LINQ.
    left:startIndex(Start) ?? Start, right:startIndex(End) ?? End,
    ToString:()=>Start.ToString()+'..'+End.ToString(),
    Equals:other=>ranges.has(other) && Start.Equals(other.Start) && End.Equals(other.End),
    GetOffsetAndLength(length) {
      const start = Start.GetOffset(integer(length)), end = End.GetOffset(length);
      if (start<0 || end<start || end>length)
        throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid range',null,'length'));
      return makeTuple([start,end-start],[{type:'int',name:'Offset'},{type:'int',name:'Length'}],v=>v);
    }
  };
  ranges.add(result);
  return Object.freeze(result);
}

export const Range = Object.freeze({
  All:makeRange(Index.Start,Index.End),
  StartAt:start=>makeRange(start,Index.End),
  EndAt:end=>makeRange(Index.Start,end)
});
