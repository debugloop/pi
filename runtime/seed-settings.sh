set -eu
settings=$1
seed=$2
if [[ -e "$settings" ]]; then
  exit 0
fi
umask 077
if [[ -L "$settings" ]]; then
  mv -T --backup=numbered -- "$settings" "$settings.dangling"
fi
# Home Manager links the agent directory before this step. Do not overwrite
# preferences if Pi created them while activation was running.
set -C
cat "$seed" > "$settings"
