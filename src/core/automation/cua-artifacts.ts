/** Verified binary artifacts for the pinned upstream Cua Driver release.
 * Binary availability does not imply a supported, safely guarded runtime.
 */
export const cuaVersion = '0.73.0';
export type CuaArtifact = {
  readonly id: string;
  readonly archive: string;
  readonly size: number;
  readonly sha256: string;
  readonly entry: string;
  readonly files: Readonly<Record<string, string>>;
};
// The archive digests are from the release API; file digests were independently
// computed after verifying the exact archive. No installer scripts are run.
const linuxHelpers = {
  'wayland-helper/README.md': 'd103e815bd456130fc13f59b1d1a936fe46638d5bf610b5854c8c9f2a100559f',
  'wayland-helper/install.sh': '1f36c163562d8d7a3a711e69625adc33895a511a1ca0f2bb8f516c3aca0906fb',
  'wayland-helper/winrects@cua/extension.js':
    'c4d8fd0abbbf9590b8407c5e9269cdac39e73c4dd1d26860e60e79947bfdc78c',
  'wayland-helper/winrects@cua/metadata.json':
    '6714ce491a37d8762511ff2c56fb21ec3948b83a03f211e5356574c85aacbfde',
};
const artifacts: Readonly<Record<string, CuaArtifact>> = {
  'win32-x64': {
    id: 'win32-x64',
    archive: 'cua-driver-rs-0.73.0-windows-x86_64-binary.zip',
    size: 33120362,
    sha256: '39302a75c925a7ac842d9b9941f23415d50b8a3151d6d8f69997300902d41b37',
    entry: 'cua-driver.exe',
    files: {
      'cua-cursor-theme.exe': 'c6a6dd96c5278b4104699530cc320b2efb5ec0e371d72c2c74ddb074a85d53bb',
      'cua-driver-uia.exe': '14baa2bf5e4ceedf4ad7134f9993001d313857c531f1517d2f8b567e942595d3',
      'cua-driver.exe': '3319d19e0f4b0278cd739850cd45c2992e59114c4b52cb792113921737a061ac',
      'cua_driver_abi.h': 'c17169f41da321baa5e7e953323c3ad660b00790176ba381e93189fba3506587',
      'cua_driver_node_runtime.node':
        '0808d782d3a2460555c4918caa059eb6a65124a927cbfb99a9058014dc38d80a',
      'cua_driver_sdk.dll': 'a6ad3f7d499b447210bc51f87747adf4298fb03dba2a16f5662a69062b305099',
    },
  },
  'win32-arm64': {
    id: 'win32-arm64',
    archive: 'cua-driver-rs-0.73.0-windows-arm64-binary.zip',
    size: 30913034,
    sha256: '42adb4c6538de72ad2fdde7110f1a7cf7d15736783912908e51b823b862d373b',
    entry: 'cua-driver.exe',
    files: {
      'cua-driver.exe': 'e7aba00b9e42d5ab739c1a5c67c4a1db8888512c6e6bea9b96af7d4532266a71',
      'cua-cursor-theme.exe': 'f2ff014e8ab171f615d273b0baa5746a87e2abbf79ad151da0a2c497b4260985',
      'cua-driver-uia.exe': 'a4c12475fbd2623cdd2983d492d2d2914b6f596421a32d122106831527e67d71',
      'cua_driver_sdk.dll': '23469d7066b402f6009a2182f0c5d019b1a2a6389db861eb04051a602674ee3a',
      'cua_driver_node_runtime.node':
        'd67342ee05aef775e8ff7250164dd4f1da0091aa5ee1926d337f70c363118787',
      'cua_driver_abi.h': 'c17169f41da321baa5e7e953323c3ad660b00790176ba381e93189fba3506587',
    },
  },
  'linux-x64': {
    id: 'linux-x64',
    archive: 'cua-driver-rs-0.73.0-linux-x86_64-binary.tar.gz',
    size: 30928880,
    sha256: '9822c6744b1f1dc7f48702c6b06dfc08dd116b1772e97fcf5369f6e1dedcac00',
    entry: 'cua-driver',
    files: {
      'cua-driver': '9805ba67bc19c601b0d47b076f2960cfe8bb3a7bbfa3bf2b7fa0b7a895c5a5b5',
      'cua-cursor-theme': '388e30c73f7085e44e5df74d7612bb84cddc932c570d4249fa3146642acbae1f',
      'cua_driver_abi.h': 'e952620e41ac81b2d900886c7b0a24ebc6268a4edb8df88cc9971ae34af4ba0d',
      'cua_driver_node_runtime.node':
        'ea2ae5d804fcb5799aaa73a5efd802b9c9ea00d36054040f47b5ddcbb417342e',
      'libcua_driver_sdk.so': '1b6db71c817bd6c6c597e35fc93be0d76c7f6b72bb66c66bfaeb424a1303df80',
      ...linuxHelpers,
    },
  },
  'linux-arm64': {
    id: 'linux-arm64',
    archive: 'cua-driver-rs-0.73.0-linux-arm64-binary.tar.gz',
    size: 28807007,
    sha256: 'ba4a77b75989ded2fd88aecdd67edcc76f3adbae3aa385b7624dc2b1f69a083b',
    entry: 'cua-driver',
    files: {
      'cua-driver': '8d55936f8980ad390175e96c79dc14fd51a53942eb98a15583c0d3b40bb30fbb',
      'cua-cursor-theme': 'a8945dda957ccd51b2a4387305a19f9c553edb0f3f62ee6054f68dbd20d953e5',
      'cua_driver_abi.h': 'e952620e41ac81b2d900886c7b0a24ebc6268a4edb8df88cc9971ae34af4ba0d',
      'cua_driver_node_runtime.node':
        '21bbb225b922210c6939a45c3c01526d9c77a219a5bece34639f6d77db9588e6',
      'libcua_driver_sdk.so': 'd4465be8ab885d72747db0f2fd22f0af57e924a13ec260e6b92607ebadcc5143',
      ...linuxHelpers,
    },
  },
  'darwin-universal': {
    id: 'darwin-universal',
    archive: 'cua-driver-rs-0.73.0-darwin-universal-binary.tar.gz',
    size: 44984011,
    sha256: '0997559cdde4679cfa2df7cca1f2aff5f4c8927e25d488d9447a027cc7232a81',
    entry: 'cua-driver',
    files: {
      'cua-driver': '5d26189a8326cef4ac4fc4b42638997273a02cd43893833a97c27e83bcfe9ce7',
      'cua-cursor-theme': '0a87d5136d5a0fa84f53d0cc11e0fe135769e53fb8a0507cdabc0327fe6153e3',
      'libcua_driver_sdk.dylib': '1f4819b75682ade52a34bedd5720dd381b0013396c474a7105bb102846a8f78d',
      'cua_driver_node_runtime.node':
        '993f3c62f17a31cd97df6427c8a1594c981a7c5ca912dd54dd83e3bcbbdb8e4c',
      'cua_driver_abi.h': 'e952620e41ac81b2d900886c7b0a24ebc6268a4edb8df88cc9971ae34af4ba0d',
    },
  },
};
export function cuaArtifactFor(
  platform = process.platform,
  arch = process.arch,
): CuaArtifact | undefined {
  const id =
    platform === 'darwin' && (arch === 'x64' || arch === 'arm64')
      ? 'darwin-universal'
      : platform + '-' + arch;
  return Object.hasOwn(artifacts, id) ? artifacts[id] : undefined;
}
export const cuaReleaseBase =
  'https://github.com/trycua/cua/releases/download/cua-driver-rs-v' + cuaVersion + '/';
