// Virtual environment supplied by the embedding application. Never consult
// the browser, Node process, or OS for machine-specific properties.
export const PlatformID = Object.freeze({
  Win32S: 0, Win32Windows: 1, Win32NT: 2, WinCE: 3,
  Unix: 4, Xbox: 5, MacOSX: 6, Other: 7,
});

export function captureEnvironment(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('Expected environment options');
  const machineName = Object.hasOwn(options, 'machineName') ? options.machineName : undefined;
  const platform = Object.hasOwn(options, 'platform') ? options.platform : undefined;
  if (machineName !== undefined && (typeof machineName !== 'string' || machineName.length > 1048576))
    throw new TypeError('Expected a string for environment.machineName');
  if (platform !== undefined && (typeof platform !== 'string' || !Object.hasOwn(PlatformID, platform)))
    throw new TypeError('Expected a PlatformID name for environment.platform');
  const newLine = platform !== undefined && PlatformID[platform] <= PlatformID.WinCE ? '\r\n' : '\n';
  return Object.freeze({ machineName, platform, newLine });
}

export function environmentMembers({ machineName, platform, newLine }) {
  const osVersion = platform === undefined ? undefined : Object.freeze({ Platform: PlatformID[platform] });
  return Object.freeze({
    NewLine: newLine,
    get MachineName() {
      if (machineName === undefined)
        throw new Error('Environment.MachineName requires the environment.machineName option');
      return machineName;
    },
    get OSVersion() {
      if (platform === undefined)
        throw new Error('Environment.OSVersion.Platform requires the environment.platform option');
      return osVersion;
    },
  });
}
