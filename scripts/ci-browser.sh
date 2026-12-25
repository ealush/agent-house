#!/usr/bin/env bash
# The browser the page's tests run in, on a GitHub runner: the system packages Chromium needs, then
# Playwright's own build of it, then a look that it is there and starts.
#
# Each part has a short limit and a second try. On 2026-12-25 22 MB of fonts came from Ubuntu's Azure
# mirror at 22 kB/s: 16 minutes, never quite still, so apt's own timeouts didn't end it, and the job
# was cut off with every test green. The second try leaves that mirror out. Neither is cached: on
# any other day both take 15 seconds.
set -euo pipefail
cd "$(dirname "$0")/../apps/server"
playwright=node_modules/playwright-core/cli.js
node=$(command -v node)

# As root, or the limit couldn't stop the apt that playwright starts through sudo.
packages() { sudo timeout -k 10 "$1" "$node" "$playwright" install-deps chromium; }
if ! packages 120; then
  echo "::warning::the browser's system packages failed or took over 2 minutes; trying again without the Azure mirror"
  # Stopped while it unpacked, dpkg finishes that first.
  sudo dpkg --configure -a
  sudo sed -i '/azure\.archive/d' /etc/apt/apt-mirrors.txt
  packages 240
fi

browser() { timeout -k 10 "$1" "$node" "$playwright" install chromium; }
if ! browser 90; then
  echo "::warning::the browser failed to download or took over 90 seconds; trying again"
  # The lock of the one that was stopped.
  rm -rf "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}/__dirlock"
  browser 180
fi

# The tests skip without a browser, and take the runner's own Chrome when Playwright's is missing.
"$node" --input-type=module -e '
  import { chromium } from "playwright-core";
  const path = chromium.executablePath();
  const browser = await chromium.launch({ executablePath: path });
  console.log(`Chromium ${browser.version()} starts: ${path}`);
  await browser.close();
'
