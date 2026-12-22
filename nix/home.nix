inputs: {
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.dotfiles.pi;
  configDir = config.programs.pi-coding-agent.configDir;
  sharedRoot = "${configDir}/shared-config";
  hcom = config.dotfiles.hcom;
  hasOverlay = cfg.overlayRoot != null;
  # An overlay replaces the editable root and adds its launch environment.
  configRoot =
    if hasOverlay
    then cfg.overlayRoot
    else sharedRoot;
  packages = import ./packages.nix inputs pkgs;
  wrappers = import ./runtime.nix {
    inherit pkgs sharedRoot configRoot configDir;
    pi = config.programs.pi-coding-agent.package;
    hcom =
      if hcom.enable
      then hcom.package
      else null;
    tools = with pkgs; [nodejs bash python3 jq perl git coreutils gnugrep gawk mermaid-cli];
    overlay = lib.optionalString hasOverlay cfg.overlayProfileText;
    inherit (hcom) commandSetup;
  };
  defaults = lib.recursiveUpdate (lib.importJSON ../settings.json) cfg.settings;
  seed = (pkgs.formats.json {}).generate "pi-settings.json" defaults;
  checkoutLink = config.lib.file.mkOutOfStoreSymlink;
in {
  imports = [./hcom.nix];

  options.dotfiles.pi = {
    checkout = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "Optional editable Pi repository root. Activation uses the pinned source if the checkout is absent.";
    };
    settings = lib.mkOption {
      inherit ((pkgs.formats.json {})) type;
      default = {};
      description = "Overrides for the initial Pi settings. Lists replace shared lists.";
    };
    overlayRoot = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "Absolute path to the editable Pi overlay.";
    };
    overlayProfileText = lib.mkOption {
      type = lib.types.lines;
      default = "";
      description = "Additional environment setup for a Pi overlay.";
    };
    profileText = lib.mkOption {
      type = lib.types.lines;
      readOnly = true;
      description = "Sets the runtime and source paths for Pi and hcom.";
    };
    runtime = lib.mkOption {
      type = lib.types.package;
      readOnly = true;
      description = "Pi runtime used by hcom and jobs.";
    };
  };
  config = {
    dotfiles.pi = {inherit (wrappers) profileText runtime;};
    dotfiles.hcom.command = lib.mkIf hcom.enable wrappers.command;
    programs.pi-coding-agent.enable = lib.mkDefault true;
    home = {
      packages = [(lib.hiPrio wrappers.launcher)];
      activation.selectPiRoot = lib.hm.dag.entryAfter ["linkGeneration"] ''
        piRoot=${lib.escapeShellArg "${../.}"}
        piCheckout=${lib.escapeShellArg (
          if cfg.checkout == null
          then ""
          else cfg.checkout
        )}
        if [[ -n "$piCheckout" && -d "$piCheckout" ]]; then
          piRoot="$piCheckout"
        fi
        run ${pkgs.coreutils}/bin/ln -sfnT "$piRoot" ${lib.escapeShellArg sharedRoot}
      '';
      activation.seedPiSettings = lib.hm.dag.entryAfter ["linkGeneration"] ''
        run ${pkgs.bash}/bin/bash ${../runtime/seed-settings.sh} ${lib.escapeShellArg "${configDir}/settings.json"} ${seed}
      '';
      file = {
        "${configDir}/extensions/shared-agents" = lib.mkIf hasOverlay {
          source = ../optional-extensions/shared-agents;
        };
        "${configDir}/AGENTS.md".source = checkoutLink "${configRoot}/AGENTS.md";
        "${configDir}/APPEND_SYSTEM.md".source = checkoutLink "${sharedRoot}/APPEND_SYSTEM.md";
        "${configDir}/keybindings.json".source = checkoutLink "${sharedRoot}/keybindings.json";
        "${configDir}/packages/compound-engineering".source = packages.compound-engineering;
        # The subagent settings menu writes global defaults when the file is writable.
        "${configDir}/subagents.json".source = ../subagents.json;
        "documents/notes/.compound-engineering/config.yaml".source = ../compound-engineering/config.yaml;
      };
    };
  };
}
