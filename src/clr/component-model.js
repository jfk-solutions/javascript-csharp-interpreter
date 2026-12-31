import {makeException} from '../runtime/errors.js';

function optionalText(value) {
  if (value != null && typeof value !== 'string') throw new TypeError('Expected a string or null');
  return value ?? null;
}

export function componentModel({tag}) {
  function PropertyChangedEventArgs(propertyName) {
    // Both null and the empty string can signal a change to all properties.
    const args = Object.freeze({PropertyName: optionalText(propertyName)});
    tag?.(args, 'PropertyChangedEventArgs', 'System.ComponentModel.PropertyChangedEventArgs',
      'EventArgs', 'System.EventArgs');
    return args;
  }

  function InvalidEnumArgumentException(message) {
    const Name = 'InvalidEnumArgumentException';
    const fullName = 'System.ComponentModel.' + Name;
    const Message = optionalText(message) ?? 'Exception of type \'System.ComponentModel.InvalidEnumArgumentException\' was thrown.';
    const error = makeException(Name,Message,null,null);
    tag?.(error, Name, fullName, 'ArgumentException', 'System.ArgumentException',
      'SystemException', 'System.SystemException', 'Exception', 'System.Exception');
    return error;
  }

  return {classes: {PropertyChangedEventArgs, InvalidEnumArgumentException}};
}
