#!/bin/bash
set -euo pipefail
node --test tests/security/fam-owner-dispatch.test.mjs tests/security/fam-qa-isolation.test.mjs tests/security/local-agent-time-ago.test.mjs
