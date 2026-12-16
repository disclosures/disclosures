#!/usr/bin/env bash
#
# Hick's Queue WM — Install / Uninstall / Dev helpers
#
# Usage:
#   ./install.sh install     Install to ~/.local/share/gnome-shell/extensions/
#   ./install.sh uninstall   Remove the extension
#   ./install.sh pack        Create a distributable .zip
#   ./install.sh test        Install + restart GNOME Shell (X11) or log message (Wayland)
#   ./install.sh log         Tail the GNOME Shell journal for this extension
#

set -euo pipefail

UUID="hicks-queue-wm@matthewhendricks.net"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$UUID"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── Compile schemas ──────────────────────────────────────────────────────────

compile_schemas() {
    echo "→ Compiling GSettings schemas…"
    glib-compile-schemas "$SRC_DIR/schemas/"
    echo "  ✓ schemas/gschemas.compiled"
}

# ── Install ──────────────────────────────────────────────────────────────────

# A changed UUID allows two copies to coexist. They must not both manage windows.
check_existing_queue() {
    local enabled id
    if ! enabled=$(gnome-extensions list --enabled 2>/dev/null); then
        echo "Could not query GNOME Shell. Check for an older enabled Hick’s Queue after signing in." >&2
        [[ "$1" == install ]] || return 1
        return 0
    fi
    while IFS= read -r id; do
        if [[ "$id" == hicks-queue-wm@* && "$id" != "$UUID" ]]; then
            echo "Another Hick’s Queue is enabled. Disable it first, then rerun the installer." >&2
            printf '  gnome-extensions disable %q\n' "$id" >&2
            return 1
        fi
    done <<< "$enabled"
}

do_install() {
    check_existing_queue "${1:-install}"
    compile_schemas

    echo "→ Installing to $EXT_DIR"
    mkdir -p "$EXT_DIR"

    cp -v "$SRC_DIR"/{extension,history,indicator}.js   "$EXT_DIR/"
    cp -v "$SRC_DIR/prefs.js"       "$EXT_DIR/"
    cp -v "$SRC_DIR/metadata.json"  "$EXT_DIR/"
    cp -v "$SRC_DIR/stylesheet.css" "$EXT_DIR/"

    mkdir -p "$EXT_DIR/schemas"
    cp -v "$SRC_DIR/schemas/"*.xml          "$EXT_DIR/schemas/"
    cp -v "$SRC_DIR/schemas/gschemas.compiled" "$EXT_DIR/schemas/"

    echo ""
    echo "✓ Installed. After reloading, keep any older Hick’s Queue disabled."
    echo "  Check with: gnome-extensions list --enabled | grep '^hicks-queue-wm@'"
    echo "  Reload options:"
    echo "  1. Log out and log back in, then enable with:"
    echo "     gnome-extensions enable $UUID"
    echo ""
    echo "  2. Or on X11, restart GNOME Shell with Alt+F2 → 'r' → Enter"
    echo "     then: gnome-extensions enable $UUID"
    echo ""
    echo "  3. Or use Extension Manager / GNOME Extensions app to enable."
}

# ── Uninstall ────────────────────────────────────────────────────────────────

do_uninstall() {
    echo "→ Disabling extension…"
    gnome-extensions disable "$UUID" 2>/dev/null || true

    echo "→ Removing $EXT_DIR"
    rm -rf "$EXT_DIR"

    echo "✓ Uninstalled."
}

# ── Pack (.zip for extensions.gnome.org) ─────────────────────────────────────

do_pack() {
    compile_schemas

    local ZIPFILE="$SRC_DIR/$UUID.zip"
    echo "→ Packing $ZIPFILE"

    cd "$SRC_DIR"
    zip -r "$ZIPFILE" \
        LICENSE extension.js history.js indicator.js \
        prefs.js \
        metadata.json \
        stylesheet.css \
        schemas/org.gnome.shell.extensions.hicks-queue-wm.gschema.xml \
        schemas/gschemas.compiled

    echo "✓ Created $ZIPFILE"
    echo "  Install with: gnome-extensions install $ZIPFILE"
}

# ── Test ─────────────────────────────────────────────────────────────────────

do_test() {
    do_install test

    echo "→ Enabling extension…"
    gnome-extensions enable "$UUID"

    if [[ "${XDG_SESSION_TYPE:-}" == "x11" ]]; then
        echo "→ Restarting GNOME Shell (X11)…"
        busctl --user call org.gnome.Shell /org/gnome/Shell org.gnome.Shell Eval s 'Meta.restart("Restarting…")'
    else
        echo ""
        echo "⚠  Wayland detected — cannot restart GNOME Shell in-place."
        echo "   Log out and log back in to load changes."
    fi
}

# ── Log ──────────────────────────────────────────────────────────────────────

do_log() {
    echo "→ Tailing GNOME Shell journal (Ctrl+C to stop)…"
    journalctl -f -o cat /usr/bin/gnome-shell 2>/dev/null \
        || journalctl -f -o cat GNOME_SHELL_EXTENSION_UUID="$UUID" 2>/dev/null \
        || journalctl -f -o cat _COMM=gnome-shell | grep -i "hicks"
}

# ── Main ─────────────────────────────────────────────────────────────────────

case "${1:-install}" in
    install)    do_install ;;
    uninstall)  do_uninstall ;;
    pack)       do_pack ;;
    test)       do_test ;;
    log)        do_log ;;
    *)
        echo "Usage: $0 {install|uninstall|pack|test|log}"
        exit 1
        ;;
esac
