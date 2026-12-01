"""Reject common private and generated files from the tracked public tree."""
import subprocess
from pathlib import PurePosixPath

paths = subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0")
blocked = []
for path in filter(None, paths):
    p = PurePosixPath(path)
    name = p.name.lower()
    if (
        any(part in {".ngrok", ".ngrok2", ".cloudflared", "node_modules", "dist"} for part in p.parts)
        or (name.startswith(".env") and name not in {".env.example", ".env.sample", ".env.template"})
        or name in {".npmrc", "ngrok-private.yml", "ngrok.yml", "credentials.json", "secrets.json"}
        or (path.startswith(".vscode/") and path != ".vscode/launch.json")
        or name.endswith((".vsix", ".pem", ".key", ".pfx", ".p12", ".ppk", ".log"))
    ):
        blocked.append(path)
if blocked:
    raise SystemExit("Unexpected tracked files:\n" + "\n".join(blocked))
print("Tracked file hygiene passed (path checks, not a complete secret scanner).")
