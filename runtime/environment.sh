# Sourced by the Pi runtime and hcom after Nix sets the installation paths.
export PI_SHARED_CONFIG_ROOT PI_CONFIG_ROOT PI_CODING_AGENT_DIR
if [[ ":$PATH:" != ":$PI_TOOLS:"* ]]; then
  export PATH="$PI_TOOLS:$PATH"
fi
if [[ -n "$PI_OVERLAY" ]]; then
  # shellcheck source=/dev/null
  source "$PI_OVERLAY"
fi
if [[ -n "$PI_HCOM_BIN" ]]; then
  export HCOM_DIR="$PI_CODING_AGENT_DIR/hcom"
fi
