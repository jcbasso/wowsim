#!/bin/bash
# Builds one wowsims version next to the pinned one. Usage: tools/reference/build_version.sh <setup.sh folder> <commit>
# Leaves <folder>/v-<commit> (level 60) and <folder>/v-<commit>-levels (any level), each with bin/batchsim
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); cd "$1"; ROOT=$PWD; V="$ROOT/v-${2:0:9}"
export PATH="$ROOT/bin:$PATH"
for D in "$V" "$V-levels"; do
  [ -x "$D/bin/batchsim" ] && continue
  [ -d "$D" ] || git -C forever worktree add -q --detach "$D" "$2"
  mkdir -p "$D/cmd/batchsim" "$D/sim/core/proto"; cp "$HERE"/batchsim/*.go "$D/cmd/batchsim/"
  (cd "$D" && "$ROOT/venv/bin/python" -m grpc_tools.protoc -I=./proto --go_opt=Mgoogle/protobuf/descriptor.proto=google.golang.org/protobuf/types/descriptorpb --go_out=./sim/core ./proto/*.proto)
  if [ "$D" != "$V" ]; then git -C "$D" apply "$HERE/levels/levels.patch"; sed -i 's/spellData.LashOfPain.ByID(11780)/spellData.LashOfPain.Highest()/' "$D/sim/warlock/pets.go"; fi
  (cd "$D" && go build --tags=with_db -o bin/batchsim ./cmd/batchsim)
done
echo "$V"
