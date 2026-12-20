#!/usr/bin/env bash
exec python3 "$(dirname "$0")/../../../hcom/lifecycle.py" promote "$@"
