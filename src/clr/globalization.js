// The numeric conversions supported by System currently use invariant formatting.
const invariant = Object.freeze({Name: '', DisplayName: 'Invariant Language (Invariant Country)'});

export function globalization() {
  return {globals: {CultureInfo: Object.freeze({InvariantCulture: invariant})}};
}
