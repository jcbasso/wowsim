#!/bin/bash
# Rebuilds the wowsims reference used by the comparisons. Usage: tools/reference/setup.sh <empty folder outside this repository>
# Leaves <folder>/forever (pinned, with bin/wowsimcli and bin/batchsim) and <folder>/fnew (newer game data for sync_upstream_spells.py)
set -euo pipefail
# Move both with the weekly wowsims check in ROADMAP.md
PINNED=46742a71b2bac3092d252ede0d7c838b494cc514
NEWER=46742a71b2bac3092d252ede0d7c838b494cc514
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1"; cd "$1"; ROOT=$PWD
[ -d forever ] || git clone -q "${WOWSIMS_REPO:-https://github.com/wowsims/forever}" forever
cd forever
git checkout -q $PINNED
[ -d ../fnew ] || git worktree add -q ../fnew $NEWER
mkdir -p cmd/batchsim sim/core/proto
cp "$HERE"/batchsim/*.go cmd/batchsim/
git apply --check "$HERE/dump_requests.patch" 2>/dev/null && git apply "$HERE/dump_requests.patch"
[ -x "$ROOT/bin/protoc-gen-go" ] || GOBIN="$ROOT/bin" go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.12
[ -d "$ROOT/venv" ] || { python3 -m venv "$ROOT/venv"; "$ROOT/venv/bin/pip" -q install grpcio-tools; }
export PATH="$ROOT/bin:$PATH"
"$ROOT/venv/bin/python" -m grpc_tools.protoc -I=./proto --go_opt=Mgoogle/protobuf/descriptor.proto=google.golang.org/protobuf/types/descriptorpb --go_out=./sim/core ./proto/*.proto
go build --tags=with_db -o bin/wowsimcli ./cmd/wowsimcli
go build --tags=with_db -o bin/batchsim ./cmd/batchsim
mkdir -p cmd/sheet cmd/res
cp "$HERE"/sheet/main.go cmd/sheet/
cp "$HERE"/res/main.go cmd/res/
go build --tags=with_db -o bin/sheet ./cmd/sheet # character sheet of a request
go build --tags=with_db -o bin/res ./cmd/res # mana, rage and energy gained, and buff uptimes
# A second copy that plays any level (tools/reference/levels)
[ -d "$ROOT/flvl" ] || { git worktree add -q "$ROOT/flvl" $PINNED; mkdir -p "$ROOT/flvl/cmd/batchsim"; cp "$HERE"/batchsim/*.go "$ROOT/flvl/cmd/batchsim/"; cp sim/core/proto/*.pb.go "$ROOT/flvl/sim/core/proto/"; git -C "$ROOT/flvl" apply "$HERE/levels/levels.patch"; sed -i 's/spellData.LashOfPain.ByID(11780)/spellData.LashOfPain.Highest()/' "$ROOT/flvl/sim/warlock/pets.go"; }
(cd "$ROOT/flvl" && go build --tags=with_db -o bin/batchsim ./cmd/batchsim)
echo "ready: $ROOT/forever/bin/batchsim"
