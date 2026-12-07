#!/usr/bin/env bash
# Publishes a Bananabox release: GitHub release, Cloudflare API policy, api.json.
# Same steps as the admin panel (src/services/releasePublisher.ts).
# Usage: ./update.sh [--dry-run]
set -euo pipefail

REPO=techneoncode/bananabox-public
API=https://bananabox-api.niels-christophe.workers.dev
cd "$(dirname "$(readlink -f "$0")")"

if [[ -t 1 && -z ${NO_COLOR:-} ]]; then
  R=$'\e[31m' G=$'\e[32m' Y=$'\e[33m' B=$'\e[34m' C=$'\e[36m' D=$'\e[2m' BOLD=$'\e[1m' N=$'\e[0m'
else
  R='' G='' Y='' B='' C='' D='' BOLD='' N=''
fi
step()  { printf '\n%s==>%s %s%s%s\n' "$B$BOLD" "$N" "$BOLD" "$*" "$N"; }
ok()    { printf '  %s[ OK ]%s %s\n' "$G" "$N" "$*"; }
warn()  { printf '  %s[WARN]%s %s\n' "$Y" "$N" "$*"; }
debug() { printf '  %s[DBG ] %s%s\n' "$D" "$*" "$N"; }
die()   { printf '  %s[FAIL]%s %s\n' "$R$BOLD" "$N" "$*" >&2; exit 1; }
ask()   { local reply; read -rp "  ${C}?${N} $1 " reply || die "No input."; printf '%s' "$reply"; }
trap 'printf "\n%s[FAIL]%s Command failed at line %s: %s\n" "$R$BOLD" "$N" "$LINENO" "$BASH_COMMAND" >&2' ERR

DRY=0
case ${1:-} in
  '') ;;
  -n|--dry-run) DRY=1 ;;
  *) die "Usage: ./update.sh [--dry-run]" ;;
esac

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# pick <label> <allow_none> <files...> -> sets PICKED ('' when skipped)
pick() {
  local label=$1 none=$2 i=1 f n
  shift 2
  printf '\n  %s%s%s\n' "$BOLD" "$label" "$N"
  for f in "$@"; do
    printf '    %s%2d)%s %-45s %s%s, %s%s\n' "$C" $((i++)) "$N" "$f" "$D" "$(du -h "$f" | cut -f1)" "$(date -r "$f" '+%F %H:%M')" "$N"
  done
  ((none)) && printf '    %s 0)%s none\n' "$C" "$N"
  n=$(ask "Number:")
  PICKED=''
  if ((none)) && [[ $n == 0 ]]; then return; fi
  [[ $n =~ ^[1-9][0-9]*$ ]] && ((n <= $#)) || die "Invalid choice: '$n'"
  PICKED=${!n}
}

# Calls the Worker. The token goes through a file descriptor so it never shows up in `ps`.
api() {
  local method=$1 path=$2 status
  shift 2
  status=$(curl -sS -X "$method" -o "$tmp/api.json" -w '%{http_code}' \
    -H @<(printf 'Authorization: Bearer %s' "$TOKEN") "$@" "$API$path") || die "Cannot reach $API"
  debug "$method $path -> HTTP $status" >&2
  [[ $status == 2* ]] || die "API error $status: $(head -c 500 "$tmp/api.json")"
  jq -ec .data "$tmp/api.json" || die "Unexpected API response: $(head -c 500 "$tmp/api.json")"
}

step "Preflight"
for c in gh jq curl unzip; do command -v "$c" >/dev/null || die "Missing command: $c"; done
gh auth status >/dev/null 2>&1 || die "GitHub CLI is not logged in. Run: gh auth login"
[[ -r .admin_token ]] || die ".admin_token not found in $PWD"
TOKEN=$(tr -d '\r\n' < .admin_token)
[[ -n $TOKEN ]] || die ".admin_token is empty"
policy=$(api GET /v1/policy)
current=$(jq -er .version <<<"$policy")
ok "GitHub CLI logged in, admin token accepted"
ok "Version currently served by the API: $current"
((DRY)) && warn "Dry run: nothing will be published"

step "Choose the files"
shopt -s nullglob
vsix_files=(*.vsix)
zip_files=(*.zip clion/build/*.zip clion/build/distributions/*.zip)
((${#vsix_files[@]})) || die "No .vsix here. Run: npm run package"
pick "VS Code extension (.vsix)" 0 "${vsix_files[@]}"
vsix=$PICKED
clion=''
if ((${#zip_files[@]})); then
  pick "CLion plugin (.zip)" 1 "${zip_files[@]}"
  clion=$PICKED
else
  warn "No CLion ZIP found (npm run clion:build)"
fi

step "Version"
manifest=$(unzip -p "$vsix" extension/package.json) || die "$vsix is not a VSIX"
built=$(jq -r .version <<<"$manifest")
[[ $(jq -r '.publisher + "." + .name' <<<"$manifest") == techneoncode.bananabox ]] || die "$vsix is not Bananabox"
version=$(ask "Version to release [$built]:")
version=${version:-$built}
version=${version#v}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Version must be major.minor.patch, got '$version'"
# A mismatch would make every installed extension ask to update forever.
[[ $version == "$built" ]] || die "$vsix contains version $built, not $version. Bump package.json then: npm run package"
tag=v$version
newest=$(printf '%s\n%s\n' "$current" "$version" | sort -V | tail -n1)
[[ $newest == "$version" ]] || die "$version is older than the served version $current"

if [[ -n $clion ]]; then
  unzip -Z1 "$clion" | grep -Eq '(^|/)lib/[^/]+\.jar$' || die "$clion is not a CLion plugin ZIP"
  [[ $clion == *"$version"* ]] || die "$clion does not carry version $version in its name"
fi

# The Worker only accepts these exact asset names.
vsix_name=bananabox-$version.vsix
clion_name=bananabox-clion-$version.zip
assets=("$tmp/$vsix_name")
cp "$vsix" "$tmp/$vsix_name"
[[ -n $clion ]] && { cp "$clion" "$tmp/$clion_name"; assets+=("$tmp/$clion_name"); }

base=https://github.com/$REPO/releases/download/$tag
latest=$base/$vsix_name
clion_latest=''
[[ -n $clion ]] && clion_latest=$base/$clion_name

# An existing release means an earlier run stopped halfway: only the API and api.json remain.
exists=0
if found=$(gh release view "$tag" -R "$REPO" --json assets -q '.assets[].name' 2>"$tmp/gh.err"); then
  exists=1
  grep -qx "$vsix_name" <<<"$found" || die "Release $tag exists without $vsix_name. Delete it first."
  clion_latest=''
  grep -qx "$clion_name" <<<"$found" && clion_latest=$base/$clion_name
  warn "Release $tag already exists: it is kept, only the API and api.json will be updated"
else
  grep -qi 'release not found' "$tmp/gh.err" || die "gh: $(cat "$tmp/gh.err")"
  [[ $version != "$current" ]] || die "$version is already served by the API"
fi

awk -v h="## [$version]" 'index($0, h) == 1 {on=1; next} on && /^## \[/ {exit} on' CHANGELOG.md > "$tmp/notes.md"
notes=(--notes-file "$tmp/notes.md")
if ! grep -q '[^[:space:]]' "$tmp/notes.md"; then
  notes=(--generate-notes)
  warn "No '## [$version]' section in CHANGELOG.md: GitHub will generate the notes"
fi

step "Summary"
printf '  %-8s %s%s%s -> %s%s%s\n' Version "$D" "$current" "$N" "$G$BOLD" "$version" "$N"
printf '  %-8s %s\n' VSIX "$vsix" CLion "${clion_latest:-none}"
[[ -n $clion_latest ]] || warn "No CLion ZIP: the API will stop offering a CLion download"
[[ -z $(git status --porcelain --untracked-files=no) ]] \
  || warn "Uncommitted changes: the tag $tag points at origin/main, which does not include them"
if ((DRY)); then ok "Dry run complete, nothing published"; exit 0; fi
[[ $(ask "Publish $tag to all users? [y/N]") == [yY] ]] || die "Aborted, nothing published"

step "1/3 GitHub release"
if ((exists)); then
  ok "Already published"
else
  gh release create "$tag" "${assets[@]}" -R "$REPO" --target main --title "Bananabox $version" "${notes[@]}"
  ok "Release $tag created"
fi

step "2/3 Cloudflare API"
body=$(jq -c --arg v "$version" --arg l "$latest" --arg c "$clion_latest" \
  '.version = $v | .latest = $l | .clion_latest = (if $c == "" then null else $c end)' <<<"$policy")
debug "PUT body: $body"
api PUT /v1/policy -H 'Content-Type: application/json' --data-binary "$body" >/dev/null
served=$(api GET /v1/policy | jq -r .version)
[[ $served == "$version" ]] || die "API still serves $served"
ok "API now serves $version"

step "3/3 api.json (for old versions that still read it)"
# Edited on GitHub directly, so local uncommitted work is left alone.
file=$(gh api "repos/$REPO/contents/api.json?ref=main")
jq -r .content <<<"$file" | base64 -d > "$tmp/old.json"
clion_json=null
[[ -n $clion_latest ]] && clion_json="\"$clion_latest\""
sed -E -e "s#(\"version\":[[:space:]]*)\"[^\"]*\"#\1\"$version\"#" \
  -e "s#(\"latest\":[[:space:]]*)\"[^\"]*\"#\1\"$latest\"#" \
  -e "s#(\"clion_latest\":[[:space:]]*)(null|\"[^\"]*\")#\1$clion_json#" \
  "$tmp/old.json" > "$tmp/new.json"
if cmp -s "$tmp/old.json" "$tmp/new.json"; then
  ok "api.json already up to date"
else
  gh api -X PUT "repos/$REPO/contents/api.json" -f message="release: $version" -f branch=main \
    -f sha="$(jq -r .sha <<<"$file")" -f content="$(base64 -w0 "$tmp/new.json")" >/dev/null
  ok "api.json committed on main (run: git pull)"
fi

printf '\n%s%s Bananabox %s is live %s\n  https://github.com/%s/releases/tag/%s\n' "$G" "$BOLD" "$version" "$N" "$REPO" "$tag"
