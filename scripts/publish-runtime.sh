#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mode=${1:---check}
[[ "$mode" == --check || "$mode" == --publish ]] || exit 2
version=$(node -p "require('./package.json').version")
tag="runtime-v$version"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
npm pack --silent --ignore-scripts --pack-destination "$stage"
tar -xzf "$stage/dsh-weixin-$version.tgz" -C "$stage"
(
  cd "$stage/package"
  node --input-type=commonjs <<'JS'
const fs = require('node:fs')
const pkg = require('./package.json')
if (pkg.name !== 'dsh-weixin' || !pkg.dsh.client) throw Error('Invalid plugin manifest')
for (const path of [pkg.main, pkg.types, pkg.exports['./client'], pkg.dsh.bundle.patch, 'assets/clawbot.png']) {
  if (!fs.statSync(path).isFile()) throw Error(path)
}
delete pkg.devDependencies
delete pkg.scripts
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n')
JS
)
[[ "$mode" == --publish ]] || exit 0

# Build a separate Git tree without changing the source checkout.
gitdir=$(git rev-parse --absolute-git-dir)
tree=$(
  cd "$stage/package"
  export GIT_DIR="$gitdir" GIT_WORK_TREE="$PWD" GIT_INDEX_FILE="$stage/index"
  git add -f -- .
  git write-tree
)
source_sha=$(git rev-parse HEAD)
[[ "$source_sha" == "$(git ls-remote --exit-code origin refs/heads/main | cut -f1)" ]] || {
  echo "源码已落后于 main，跳过发布"
  exit 0
}
if git show-ref --verify --quiet "refs/tags/$tag"; then
  git merge-base --is-ancestor "$tag" origin/release
  git diff --quiet "$tag" "$tree" -- . ':!*.md' || {
    echo "运行包已变化，请先更新插件版本号" >&2
    exit 1
  }
  echo "$tag 已发布，跳过重复发布"
  exit 0
fi
set --
if git show-ref --verify --quiet refs/remotes/origin/release; then
  set -- -p origin/release
fi
commit=$(git commit-tree "$tree" "$@" -m "构建 dsh-weixin $version（源码 $source_sha）")
git push --atomic origin "$commit:refs/heads/release" "$commit:refs/tags/$tag"
