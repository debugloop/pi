{
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.dotfiles.hcom;
  package = import ./hcom-package.nix pkgs;
  hcomDir = "${config.programs.pi-coding-agent.configDir}/hcom";
  toml = pkgs.formats.toml {};
  presets = toml.generate "hcom-presets.toml" {
    launch.notes = builtins.readFile ../hcom/hcom-notes.md;
    terminal.presets = cfg.terminalPresets;
  };
  python = pkgs.python3.withPackages (ps: [ps.tomlkit]);
in {
  options.dotfiles.hcom = {
    enable = lib.mkEnableOption "hcom for Pi";
    package = lib.mkOption {
      type = lib.types.package;
      readOnly = true;
      description = "Hcom package used by the Pi runtime.";
    };
    command = lib.mkOption {
      type = lib.types.package;
      readOnly = true;
      description = "Hcom command configured for the local agent state.";
    };
    lifecycle = lib.mkOption {
      type = lib.types.path;
      readOnly = true;
      default = ../hcom/lifecycle.py;
      description = "Python helper for safe hcom session transitions.";
    };
    terminalPresets = lib.mkOption {
      inherit (toml) type;
      default = {};
      description = "Terminal presets to merge into the user's hcom configuration.";
    };
    commandSetup = lib.mkOption {
      type = lib.types.lines;
      default = "";
      description = "Host shell commands to run before starting hcom.";
    };
  };
  config = lib.mkIf cfg.enable {
    dotfiles.hcom = {inherit package;};
    home.packages = [cfg.command];
    home.activation.hcomTerminals = lib.hm.dag.entryAfter ["writeBoundary"] ''
      run ${python}/bin/python3 ${../hcom/install-hcom-presets.py} ${lib.escapeShellArg "${hcomDir}/config.toml"} ${presets}
    '';
  };
}
