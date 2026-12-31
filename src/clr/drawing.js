export function drawing({tag}) {
  function namedColor(name, argb) {
    // Color.ToArgb returns a signed Int32 even when alpha sets the high bit.
    const color = Object.freeze({Name: name, ToArgb: () => argb | 0});
    tag?.(color, 'Color', 'System.Drawing.Color', 'ValueType', 'System.ValueType');
    return color;
  }

  const Color = Object.freeze({
    Black: namedColor('Black', 0xff000000),
    Yellow: namedColor('Yellow', 0xffffff00),
  });
  return {globals: {Color}};
}
