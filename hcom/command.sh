inherited_bus="${HCOM_DIR:-}"
# shellcheck source=/dev/null
source "$PI_ENV_FILE"
if [[ -n "$inherited_bus" && "$inherited_bus" != "$HCOM_DIR" ]]; then
  install_bus="$HCOM_DIR"
  unset "${!HCOM_@}"
  export HCOM_DIR="$install_bus"
fi
# Do not pass an agent's own launch tag to every child it starts.
if [[ -n "${HCOM_PROCESS_ID:-}" ]]; then
  unset HCOM_TAG
fi
launcher="$(command -v pi)"
# A nested hcom process may still have the private runtime first on PATH.
if [[ -n "$launcher" && "$launcher" != "$PI_RUNTIME_BIN/pi" ]]; then
  export PI_PROFILE_LAUNCHER="$launcher"
fi
export HCOM_TITLE_MODE=combined
export HCOM_RELAY_ENABLED=0
export HCOM_BOOTSTRAP_EXCLUDE=rules
# shellcheck source=/dev/null
source "$PI_HCOM_SETUP"
export PATH="$PI_HCOM_BIN:$PI_RUNTIME_BIN:$PATH"
exec "$PI_HCOM_BIN/hcom" "$@"
