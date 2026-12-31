import {decimal,decimalNumber,isDecimal} from '../decimal.js';
import {fit64} from '../integer.js';
import {Thrown} from '../runtime/errors.js';
import {genericMethod} from '../runtime/host.js';
import {simple} from '../runtime/types.js';

const supported = new Set(['byte','short','int','long','float','double','decimal']);
const limits = {byte:[0,255],short:[-32768,32767],int:[-2147483648,2147483647]};
const fail = (Name,Message)=>{throw new Thrown({Name,Message});};

function text(value,optional = false) {
  if (value == null && optional) return null;
  if (value == null) fail('ArgumentNullException','A metric name is required.');
  if (typeof value !== 'string') fail('ArgumentException','Expected metric text.');
  return value;
}

function measurement(type,value) {
  // Never coerce an arbitrary host or script object across the sink boundary.
  if (typeof value !== 'number' && typeof value !== 'bigint' && !isDecimal(value))
    fail('ArgumentException','Expected a numeric measurement.');
  if (type === 'decimal') return decimalNumber(decimal(value));
  if (isDecimal(value)) fail('ArgumentException','Expected a decimal histogram.');
  if (type === 'double') return Number(value);
  if (type === 'float') return Math.fround(Number(value));
  if (typeof value === 'number' && !Number.isSafeInteger(value))
    fail('ArgumentOutOfRangeException','Expected an exact integer.');
  if (type === 'long') return fit64(value,type,true);
  const [min,max] = limits[type];
  if (value < min || value > max) fail('ArgumentOutOfRangeException','Measurement outside histogram range.');
  return Number(value);
}

export function metrics({tag,onMeasurement} = {}) {
  function Meter(name,version = null) {
    name = text(name);
    version = text(version,true);
    let disposed = false;
    const enabled = ()=>!disposed && typeof onMeasurement === 'function';
    const instruments = new Map();
    const meter = Object.freeze({
      Name:name,Version:version,
      CreateHistogram:genericMethod((types,instrument,unit = null,description = null)=>{
        const [requested] = types;
        const type = types.length === 1 && typeof requested === 'string' && /^(?:System\.)?\w+$/.test(requested)
          ? simple(requested) : null;
        if (!supported.has(type)) fail('NotSupportedException','Unsupported histogram numeric type.');
        instrument = text(instrument);
        unit = text(unit,true);
        description = text(description,true);
        // Bound per-meter interning even when scripts generate instrument names.
        const key = instrument.length + (unit?.length ?? 0) + (description?.length ?? 0) <= 1024
          ? JSON.stringify([type,instrument,unit,description]) : null;
        if (key && instruments.has(key)) return instruments.get(key);
        const histogram = Object.freeze({
          Name:instrument,Meter:meter,Unit:unit,Description:description,IsObservable:false,
          get Enabled() { return enabled(); },
          Record(input) {
            if (!enabled()) return;
            const value = measurement(type,input);
            const sample = {meter:name,name:instrument,value};
            if (unit !== null) sample.unit = unit;
            onMeasurement(sample);
          }
        });
        const label = 'Histogram<' + type + '>';
        tag?.(histogram,label,'System.Diagnostics.Metrics.' + label,'Histogram','Instrument<' + type + '>','Instrument');
        if (!disposed && key && instruments.size < 1024) instruments.set(key,histogram);
        return histogram;
      }),
      Dispose() { disposed = true; instruments.clear(); }
    });
    tag?.(meter,'Meter','System.Diagnostics.Metrics.Meter','IDisposable','System.IDisposable');
    return meter;
  }
  return {classes:{Meter},dispose() { onMeasurement = undefined; }};
}
