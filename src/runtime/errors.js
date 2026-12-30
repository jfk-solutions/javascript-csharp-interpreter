// Script catch blocks must never intercept evaluator limits or access violations.
export class Thrown extends Error {
  constructor(value) {
    super(typeof value === 'string' ? value : typeof value?.Message === 'string' ? value.Message : 'Script exception');
    this.value = value;
  }
}
