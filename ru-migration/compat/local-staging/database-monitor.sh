#!/usr/bin/env bash
# A failed Podman inspection can mean the local VM disappeared. Count unknown
# states as failures too, while allowing brief interruptions to recover.
database_probe_failures=0
record_database_probe() {
  if [[ "${1:-unknown}" == true ]]; then
    database_probe_failures=0
  else
    ((database_probe_failures+=1))
  fi
  (( database_probe_failures < 3 ))
}
