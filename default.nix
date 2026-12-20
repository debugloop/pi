{inputs, ...}: let
  pins =
    if inputs.pi ? compound-engineering
    then inputs.pi
    else (import ./.tack) {};
in {
  flake.modules.homeManager = {
    pi = {lib, ...}: {
      imports = [(import ./nix/home.nix pins)];
      dotfiles.hcom.enable = lib.mkDefault true;
    };
    hcom = ./nix/hcom.nix;
  };
  perSystem = {pkgs, ...}: {
    packages = import ./nix/packages.nix pins pkgs;
  };
}
