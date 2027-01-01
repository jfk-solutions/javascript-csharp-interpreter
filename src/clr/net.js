import { ipAddress } from './ip-address.js';
import { httpListeners } from './http-listener.js';

export function net(context) {
  const values=ipAddress(context);
  const listeners=httpListeners(context);
  return {...values,...listeners,classes:{...values.classes,...listeners.classes}};
}
