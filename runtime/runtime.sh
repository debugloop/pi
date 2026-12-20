# hcom discovers this private pi through PATH. Child commands must find the
# public wrappers instead, including when a nested launch repeated the prefix.
if [[ -n "$PI_HCOM_BIN" ]]; then
  path=":$PATH:"
  for directory in "${0%/*}" "$PI_HCOM_BIN"; do
    while [[ $path == *":$directory:"* ]]; do
      path=${path//":$directory:"/:}
    done
  done
  path=${path#:}
  export PATH="${path%:}"
else
  unset "${!HCOM_@}"
fi

# Direct invocations can use an isolated agent directory. Managed sessions
# must use the installation that owns the hcom bus.
inherited_agent_dir=""
if [[ -z "${HCOM_LAUNCHED:-}" ]]; then
  inherited_agent_dir="${PI_CODING_AGENT_DIR:-}"
fi
# shellcheck source=/dev/null
source "$PI_ENV_FILE"
if [[ -n "$inherited_agent_dir" ]]; then
  export PI_CODING_AGENT_DIR="$inherited_agent_dir"
  if [[ -n "$PI_HCOM_BIN" ]]; then
    export HCOM_DIR="$PI_CODING_AGENT_DIR/hcom"
  fi
fi
mkdir -p "$PI_CODING_AGENT_DIR" || exit 1
exec "$PI_BINARY" "$@"
