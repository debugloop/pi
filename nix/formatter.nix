pkgs: let
  inherit (pkgs.lib) getExe;
  mdformat = pkgs.mdformat.withPlugins (ps: [ps.mdformat-frontmatter]);
  statixFix = pkgs.writeShellScript "statix-fix" ''
    set -e
    for file in "$@"; do
      ${getExe pkgs.statix} fix "$file"
    done
  '';
  formatter = command: includes: options: {inherit command includes options;};
  toml = (pkgs.formats.toml {}).generate "treefmt.toml" {
    excludes = [".tack/default.nix"];
    formatter = {
      alejandra = formatter (getExe pkgs.alejandra) ["*.nix"] [];
      deadnix = formatter (getExe pkgs.deadnix) ["*.nix"] ["--edit"];
      statix = formatter "${statixFix}" ["*.nix"] [];
      mdformat = formatter (getExe mdformat) ["*.md"] ["--number"];
      stylua = formatter (getExe pkgs.stylua) ["*.lua"] [];
      prettier = formatter (getExe pkgs.prettier) ["*.ts" "*.mjs"] ["--write"];
    };
  };
in
  pkgs.writeShellApplication {
    name = "pi-fmt";
    text = ''
      exec ${getExe pkgs.treefmt} --tree-root-file flake.nix --config-file ${toml} "$@"
    '';
  }
