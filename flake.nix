{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = {nixpkgs, ...} @ args: let
    inputs = (import ./.tack) {overrides = args.tackOverrides or {};};
    pkgs = nixpkgs.legacyPackages.x86_64-linux;
    packages = import ./nix/packages.nix inputs pkgs;
  in {
    packages.x86_64-linux = packages // {default = packages.pi;};
    homeManagerModules.default = import ./nix/home.nix inputs;
    flakeModules.default = import ./default.nix;
    formatter.x86_64-linux = import ./nix/formatter.nix pkgs;
    devShells.x86_64-linux.default = pkgs.mkShell {
      packages = [pkgs.git pkgs.tack];
      shellHook = ''
        bash ${./scripts/install-hooks.sh}
      '';
    };
    checks.x86_64-linux = import ./nix/checks.nix pkgs packages;
  };
}
