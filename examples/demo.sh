#!/usr/bin/env bash
#
# longrun demo — two "VMs" sharing memory through a local git remote.
#
# Run:  bash examples/demo.sh
#
# Produces a side-by-side flow showing cold VM 1 writing, warm VM 2
# recalling without re-reading the code. Use asciinema to record:
#
#   asciinema rec demo.cast -c "bash examples/demo.sh"
#

set -euo pipefail

BIN="${LONGRUN_BIN:-$(pwd)/dist/cli.js}"
ROOT="$(mktemp -d -t longrun-demo-XXXXXX)"
ORIGIN="$ROOT/origin.git"
VM_A="$ROOT/vm-A"
VM_B="$ROOT/vm-B"

info() { printf "\033[1;36m==>\033[0m %s\n" "$*"; }

# Scaffold a bare origin + a sample repo with a single file on main.
git init -q --bare "$ORIGIN"

init_vm() {
  local dir="$1"
  mkdir -p "$dir"
  pushd "$dir" >/dev/null
  git init -q
  git config user.email demo@longrun.local
  git config user.name demo
  git remote add origin "$ORIGIN"
  popd >/dev/null
}

init_vm "$VM_A"
cat > "$VM_A/README.md" <<'MD'
# demo repo
MD
mkdir -p "$VM_A/api/auth"
cat > "$VM_A/api/auth/middleware.ts" <<'TS'
export function verifyJWT(token: string): boolean {
  return token.startsWith("ey");
}
TS

pushd "$VM_A" >/dev/null
git add -A && git commit -qm "init"
git push -qu origin main
popd >/dev/null

info "VM A opens its first task: 'understand auth + add rate limiting'"
pushd "$VM_A" >/dev/null
"$BIN" link
info "VM A learned something durable — writes it to memory"
echo "The auth middleware validates JWT tokens by calling verifyJWT in api/auth/middleware.ts. Used by every protected route under api/routes/." | \
  "$BIN" write --kind project --title "Auth middleware flow" --refs "api/auth/middleware.ts::verifyJWT"
popd >/dev/null

info "Some time passes. Replicas spins up a fresh VM for the next ticket."
init_vm "$VM_B"
pushd "$VM_B" >/dev/null
git pull -q origin main
info "VM B's first action: longrun link + recall — not cold-reading anymore"
"$BIN" link
"$BIN" recall "auth"
info "VM B saw what VM A learned. No re-reading of api/auth/middleware.ts needed."
popd >/dev/null

info "Later: someone refactors the codebase and renames verifyJWT → validate"
pushd "$VM_B" >/dev/null
sed -i.bak 's/verifyJWT/validate/' api/auth/middleware.ts
rm -f api/auth/middleware.ts.bak

info "longrun verify catches the drift automatically"
"$BIN" verify || true
info "A new agent can now supersede the stale entry without re-reading everything"
popd >/dev/null

info "Cleanup"
rm -rf "$ROOT"

cat <<'OUT'

── what you just saw ──
1. VM A wrote one structured memory tied to a symbol it observed.
2. VM B, on a fresh sandbox, started warm: recall surfaced VM A's work
   without re-reading any source file.
3. A refactor renamed the referenced symbol. `longrun verify` flagged the
   entry as stale with zero LLM calls.

This is the core loop: portable memory + deterministic drift + zero new infra.

OUT
