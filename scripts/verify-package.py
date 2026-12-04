"""Verify VSIX layout, manifest identity and archive integrity before upload."""
import hashlib
import json
import sys
from pathlib import Path
from zipfile import ZipFile

manifest = json.loads(Path("package.json").read_text(encoding="utf-8"))
filename = f'{manifest["name"]}-{manifest["version"]}.vsix'
asset = Path(filename)
if len(sys.argv) == 2:
    assert Path(sys.argv[1]).resolve() == asset.resolve(), "VSIX path must match current manifest"
else:
    assert len(sys.argv) == 1 and list(Path(".").glob("*.vsix")) == [asset], "Expected exactly one versioned VSIX"

# VSCE normalizes the README, changelog and license filenames in the archive.
# An explicit allowlist prevents accidental publication of local files.
required = {
    "[Content_Types].xml", "extension.vsixmanifest",
    "extension/package.json", "extension/readme.md", "extension/LICENSE.txt",
    "extension/changelog.md", "extension/SECURITY.md",
    "extension/dist/extension.cjs", "extension/dist/sidebar.js",
    "extension/media/sidebar.css", "extension/media/bridge.svg",
    "extension/media/logo.png",
    "extension/THIRD_PARTY_LICENSES/ignore-MIT.txt",
    "extension/THIRD_PARTY_NOTICES.md",
    "extension/THIRD_PARTY_LICENSES/Apache-2.0.txt",
    "extension/THIRD_PARTY_LICENSES/CC0-1.0.txt",
}
allowed = required | {
    "extension/SUPPORT.md", "extension/dist/extension.cjs.LEGAL.txt",
    "extension/docs/ARCHITECTURE.md", "extension/docs/RELEASING.md",
    "extension/docs/DEVELOPER_TOOLS.md", "extension/docs/NGROK_SDK.md",
    "extension/docs/GETTING_STARTED.md", "extension/docs/CONNECTION_GUIDE.md",
    "extension/docs/PERMISSIONS.md", "extension/docs/ACTIVITY.md",
    "extension/docs/BROWSER_USE.md", "extension/docs/COMPUTER_USE.md",
    "extension/docs/automation-integration.md",
}
with ZipFile(asset) as archive:
    names = archive.namelist()
    assert len(names) == len({name.casefold() for name in names}), "Duplicate archive paths"
    assert archive.testzip() is None, "Corrupt archive"
    assert required.issubset(names), f"Missing package files: {required - set(names)}"
    assert set(names) <= allowed, f"Unexpected package files: {set(names) - allowed}"
    bundle = archive.read("extension/dist/extension.cjs")
    assert bundle.startswith(b"/* DevBridge universal build: compiled Cua guard included */"), "Universal package must include compiled Cua guard"
    assert b"TVqQ" in bundle and b"cua-guard.exe" in bundle, "Missing embedded native guard"
    embedded = json.loads(archive.read("extension/package.json"))
    for field in ("version", "name", "publisher", "main", "engines"):
        assert embedded[field] == manifest[field], f"Packaged {field} differs"
digest = hashlib.sha256(asset.read_bytes()).hexdigest()
Path("SHA256SUMS.txt").write_text(f"{digest}  {filename}\n", encoding="ascii", newline="\n")
print(f"Verified {filename}: {len(names)} archive entries, SHA-256 {digest}")
