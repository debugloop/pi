pkgs:
pkgs.hcom.overrideAttrs (finalAttrs: old: {
  version = "0.7.31";

  nativeBuildInputs = (old.nativeBuildInputs or []) ++ [pkgs.pkg-config];
  nativeCheckInputs = (old.nativeCheckInputs or []) ++ [pkgs.python3];
  buildInputs = (old.buildInputs or []) ++ [pkgs.aws-lc pkgs.sqlite];

  # The tests require the source directory to be outside the temporary directory.
  preCheck =
    (old.preCheck or "")
    + ''
      export TMPDIR="$(mktemp -d)"
      substituteInPlace tests/bundled_scripts.rs \
        --replace-fail '#!/usr/bin/env bash' '#!${pkgs.bash}/bin/bash'
    '';
  cargoCheckType = "debug";

  patches =
    (old.patches or [])
    ++ [
      ../hcom/hcom-close-window-on-exit.patch
      ../hcom/hcom-placeholder-subscriptions.patch
      ../hcom/hcom-resume-in-terminal.patch
    ];

  src = pkgs.fetchFromGitHub {
    owner = "aannoo";
    repo = "hcom";
    tag = "v${finalAttrs.version}";
    hash = "sha256-l4BMGlNLYOG50fTabG6HpekR3hY6wAIbbikd34ZpIIY=";
  };
  cargoHash = "sha256-L7Cam0t/im/UfmgeedTu+QOHmq4BsaiW5EOhthkNRHw=";
  cargoDeps = pkgs.rustPlatform.fetchCargoVendor {
    inherit (finalAttrs) src;
    name = "hcom-${finalAttrs.version}";
    hash = finalAttrs.cargoHash;
  };
})
