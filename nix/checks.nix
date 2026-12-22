pkgs: packages: let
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
      cd ${../.}/extensions
      ${script}
      touch "$out"
    '';
in {
  launcher = let
    pi = pkgs.writeShellScriptBin "pi" ''
      jq -cn --args '{args: $ARGS.positional, env: env}' -- "$@" > "$RESULT"
    '';
    hcom = pkgs.writeShellScriptBin "hcom" ''
      [[ $1 == pi && $2 == --run-here && $3 == -- ]] || exit 2
      shift 3
      export HCOM_LAUNCHED=1
      exec pi "$@"
    '';
    make = backend:
      import ./runtime.nix {
        inherit pkgs pi;
        hcom = backend;
        tools = [pkgs.jq];
        sharedRoot = "/shared checkout";
        configRoot = "/overlay's path";
        configDir = "agent dir";
        overlay = "export OVERLAY_LOADED=1";
        commandSetup = "export HOST_SETUP=1";
      };
    managed = make hcom;
    standalone = make null;
  in
    test "launcher" [pkgs.python3 pkgs.shellcheck] ''
      shellcheck -s bash ../runtime/*.sh ../hcom/command.sh
      export MANAGED=${managed.launcher}/bin/pi STANDALONE=${standalone.launcher}/bin/pi
      export PRIVATE_RUNTIME=${managed.runtime}/bin RAW_HCOM=${hcom}/bin TOOLS=${pkgs.lib.makeBinPath [pkgs.jq]}
      python3 -B ../tests/test_launcher.py
    '';
  pre-push = test "pre-push" [pkgs.python3] ''
    python3 -B ../tests/test_pre_push.py
  '';
  settings = test "settings" [pkgs.python3] ''
    python3 -B ../tests/test_pi_config.py
  '';
  package = test "package" [] ''
    bash ../tests/package.sh
  '';
  demo = test "demo" [] ''
    cd "$HOME"
    export XDG_STATE_HOME="$HOME/state" PI_CODING_AGENT_DIR="$HOME/foreign"
    ${packages.pi}/bin/pi --offline --mode rpc --no-session <<<'{"type":"get_commands"}' > responses.jsonl
    jq -es '
      [ .[] | select(.command == "get_commands" and .success) | .data.commands[].name ]
      | contains(["context", "skill:hcom", "qna"])
    ' responses.jsonl
    test -L "$XDG_STATE_HOME/pi-demo/shared-config"
    test -L "$XDG_STATE_HOME/pi-demo/packages/compound-engineering"
    test -f "$XDG_STATE_HOME/pi-demo/settings.json"
    test ! -e "$HOME/foreign"
    test ! -e "$HOME/.pi"
  '';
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
  lifecycle = test "lifecycle" [pkgs.python3] ''
    python3 -B ../tests/test_lifecycle.py
    bash ../skills/hcom/scripts/restart-in-place.sh --help
    bash ../skills/hcom/scripts/promote-to-window.sh --help
  '';
  terminal = test "terminal" [pkgs.python3 pkgs.neovim-unwrapped] ''
    python3 alt-terminal/test_altterm.py
    python3 ../tests/test_prompt_editor.py
  '';
  shared-agents = test "shared-agents" [] ''
    cd ${../optional-extensions}
    node --test */tests/*.test.mjs
  '';
}
