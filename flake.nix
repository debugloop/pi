{
  outputs = args: let
    pkgs = ((import ./.tack) {overrides = args.tackOverrides or {};}).nixpkgs.legacyPackages.x86_64-linux;
    # Public test fixture for SDK telemetry. The tests intercept delivery.
    collector = pkgs.fetchurl {
      url = "https://registry.npmjs.org/@dash0/agent-plugin-pi/-/agent-plugin-pi-0.1.34.tgz";
      hash = "sha512-dmNsRGwjh7BPIo+pVbmloKJnWnlaIZOE0d7zJs+hn86wv4UFSgylvD2OfgUAQdu6WOGJZ66qz94E0U++c4Gerw==";
    };
    test = name: tools: script:
      pkgs.runCommand "pi-${name}-tests" {
        nativeBuildInputs = [pkgs.nodejs pkgs.jq pkgs.pi-coding-agent pkgs.gitMinimal pkgs.procps] ++ tools;
      } ''
        export HOME="$TMPDIR"
        export PI_PACKAGE_ROOT=${pkgs.pi-coding-agent}/lib/node_modules/pi-monorepo
        cd ${./pi/_config}/extensions
        ${script}
        touch "$out"
      '';
  in {
    formatter.x86_64-linux = pkgs.alejandra;
    flakeModules.default = import ./default.nix;
    checks.x86_64-linux = {
      pi-extensions = test "extensions" [] ''
        shopt -s extglob
        node --import ./questionnaire/tests/host-modules.mjs --test \
          !(compact-output|present)/tests/*.test.mjs \
          questionnaire/tests/questionnaire.mjs status-bar/tests/usage.mjs openai-web/tests/web.mjs
      '';
      compact-output = test "compact-output" [] ''
        node --test compact-output/tests/*.test.mjs
      '';
      present = test "present" [pkgs.mermaid-cli] ''
        export FONTCONFIG_FILE=${pkgs.makeFontsConf {fontDirectories = [pkgs.dejavu_fonts];}}
        node --import ./questionnaire/tests/host-modules.mjs --test present/tests/present.test.mjs
      '';
      subagents = test "subagents" [] ''
        export PI_TELEMETRY_PLUGIN="$TMPDIR/collector.ts"
        tar -xOzf ${collector} package/index.ts > "$PI_TELEMETRY_PLUGIN"
        node --import ./questionnaire/tests/host-modules.mjs --test subagents/tests/agents.mjs
      '';
      background-jobs = test "background-jobs" [] ''
        node background-jobs/tests/pi-background-jobs.mjs
        set -o pipefail
        export PI_JOB_EXTENSION="$PWD/background-jobs/index.ts"
        pi --offline --no-extensions --no-skills --no-context-files --no-session \
          -e "$PWD/background-jobs/tests/pi-background-jobs-host.ts" \
          -p /test-background-jobs 2>&1 | tee "$TMPDIR/host.log"
        grep -Fq "background-jobs host tests passed" "$TMPDIR/host.log"
        node background-jobs/tests/pi-background-jobs-rpc.mjs
      '';
      terminal = test "terminal" [pkgs.python3 pkgs.neovim-unwrapped] ''
        python3 alt-terminal/test_altterm.py
        python3 ../tests/test_prompt_editor.py
      '';
      shared-agents = test "shared-agents" [] ''
        cd ${./pi/optional-extensions}
        node --test */tests/*.test.mjs
      '';
    };
  };
}
