{
  outputs = args: let
    pkgs = ((import ./.tack) {overrides = args.tackOverrides or {};}).nixpkgs.legacyPackages.x86_64-linux;
  in {
    formatter.x86_64-linux = pkgs.alejandra;
    flakeModules.default = import ./default.nix;
    checks.x86_64-linux = {
      pi-extensions = pkgs.runCommand "pi-extension-tests" {nativeBuildInputs = [pkgs.nodejs pkgs.jq];} ''
        export HOME="$TMPDIR"
        export PI_PACKAGE_ROOT=${pkgs.pi-coding-agent}/lib/node_modules/pi-monorepo
        cd ${./pi/_config}/extensions
        node --import ./questionnaire/tests/host-modules.mjs --test \
          exit/tests/exit.test.mjs questionnaire/tests/questionnaire.mjs hcom-session-name/tests/hcom-session-name.test.mjs \
          pin-table/tests/pin-table.test.mjs supervisor-board/tests/board.test.mjs pinned-prompt/tests/prompt.test.mjs status-bar/tests/usage.mjs
        cd ${./pi/optional-extensions}
        node --test shared-agents/tests/shared-agents.test.mjs
        touch "$out"
      '';
    };
  };
}
