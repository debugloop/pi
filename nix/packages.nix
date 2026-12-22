inputs: pkgs: let
  compound-engineering = import ./compound-engineering.nix {inherit inputs pkgs;};
  root = "${../.}";
  demo = import ./runtime.nix {
    inherit pkgs;
    pi = pkgs.pi-coding-agent;
    sharedRoot = root;
    configRoot = root;
    # The demo launcher supplies its agent directory at run time.
    configDir = "";
  };
in {
  pi = pkgs.writeShellApplication {
    name = "pi";
    runtimeInputs = [pkgs.coreutils pkgs.neovim];
    text = ''
      export PI_CODING_AGENT_DIR="''${XDG_STATE_HOME:-$HOME/.local/state}/pi-demo"
      export PI_PROFILE_LAUNCHER="$0"
      export PATH="''${0%/*}:$PATH"
      umask 077
      mkdir -p "$PI_CODING_AGENT_DIR/packages"
      ln -sfnT ${root} "$PI_CODING_AGENT_DIR/shared-config"
      for file in AGENTS.md APPEND_SYSTEM.md keybindings.json subagents.json; do
        ln -sfnT ${root}/"$file" "$PI_CODING_AGENT_DIR/$file"
      done
      ln -sfnT ${compound-engineering} "$PI_CODING_AGENT_DIR/packages/compound-engineering"
      ${pkgs.bash}/bin/bash ${../runtime/seed-settings.sh} "$PI_CODING_AGENT_DIR/settings.json" ${../settings.json}
      exec ${demo.launcher}/bin/pi "$@"
    '';
  };
  hcom = import ./hcom-package.nix pkgs;
  inherit compound-engineering;
}
