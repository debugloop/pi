{
  pkgs,
  pi,
  hcom ? null,
  tools ? (with pkgs; [nodejs bash python3 jq perl git coreutils gnugrep gawk mermaid-cli]),
  sharedRoot,
  configRoot,
  configDir,
  overlay ? "",
  commandSetup ? "",
}: let
  inherit (pkgs) lib;
  script = file: vars: lib.toShellVars vars + "\n" + builtins.readFile file;
  environment = pkgs.writeText "pi-environment.sh" (script ../runtime/environment.sh {
    PI_SHARED_CONFIG_ROOT = sharedRoot;
    PI_CONFIG_ROOT = configRoot;
    PI_CODING_AGENT_DIR = configDir;
    PI_TOOLS = lib.makeBinPath tools;
    PI_OVERLAY = lib.optionalString (overlay != "") "${pkgs.writeText "pi-overlay.sh" overlay}";
  });
  PI_HCOM_BIN = lib.optionalString (hcom != null) "${hcom}/bin";
  PI_ENV_FILE = "${environment}";
  runtime = pkgs.writeShellScriptBin "pi" (script ../runtime/runtime.sh {
    inherit PI_ENV_FILE PI_HCOM_BIN;
    PI_BINARY = "${pi}/bin/pi";
  });
  PI_RUNTIME_BIN = "${runtime}/bin";
  command = pkgs.writeShellScriptBin "hcom" (script ../hcom/command.sh {
    inherit PI_ENV_FILE PI_HCOM_BIN PI_RUNTIME_BIN;
    PI_HCOM_SETUP = "${pkgs.writeText "hcom-setup.sh" commandSetup}";
  });
  launcher = pkgs.writeShellScriptBin "pi" (script ../runtime/launcher.sh {
    inherit PI_RUNTIME_BIN;
    PI_HCOM_COMMAND = "${command}/bin/hcom";
  });
in {
  inherit runtime command;
  launcher =
    if hcom == null
    then runtime
    else launcher;
  profileText = lib.toShellVars {inherit PI_ENV_FILE PI_HCOM_BIN;} + "\nsource \"$PI_ENV_FILE\"";
}
