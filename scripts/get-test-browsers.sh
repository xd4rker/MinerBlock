#!/bin/sh
# Downloads the Firefox builds and geckodriver used by test/browser/firefox.mjs
# into $MB_TEST_CACHE (default ~/.cache/minerblock-test). Already present
# versions are skipped. Chromium comes from Playwright instead:
#   npx playwright install chromium
set -eu

FIREFOX_STABLE=161.0
FIREFOX_ESR=128.14.0esr   # oldest supported (strict_min_version 128.0)
GECKODRIVER=0.37.1

DIR=${MB_TEST_CACHE:-$HOME/.cache/minerblock-test}
mkdir -p "$DIR/bin"

firefox() { # <dir> <version>
    if [ -x "$DIR/$1/firefox/firefox" ] && "$DIR/$1/firefox/firefox" --version | grep -q "${2%esr}"; then
        echo "$1: Firefox $2 present"
        return
    fi
    rm -rf "${DIR:?}/$1" && mkdir -p "$DIR/$1"
    base="https://archive.mozilla.org/pub/firefox/releases/$2/linux-x86_64/en-US/firefox-$2"
    echo "$1: downloading Firefox $2"
    curl -fsSL "$base.tar.xz" | tar -xJ -C "$DIR/$1" 2>/dev/null \
        || curl -fsSL "$base.tar.bz2" | tar -xj -C "$DIR/$1"
}

firefox firefox-stable "$FIREFOX_STABLE"
firefox firefox-esr "$FIREFOX_ESR"

if "$DIR/bin/geckodriver" --version 2>/dev/null | grep -q "$GECKODRIVER"; then
    echo "geckodriver $GECKODRIVER present"
else
    echo "downloading geckodriver $GECKODRIVER"
    curl -fsSL "https://github.com/mozilla/geckodriver/releases/download/v$GECKODRIVER/geckodriver-v$GECKODRIVER-linux64.tar.gz" \
        | tar -xz -C "$DIR/bin"
fi
