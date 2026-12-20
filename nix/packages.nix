inputs: pkgs: {
  pi = pkgs.pi-coding-agent;
  hcom = import ./hcom-package.nix pkgs;
  compound-engineering = import ./compound-engineering.nix {inherit inputs pkgs;};
}
