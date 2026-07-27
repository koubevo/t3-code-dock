#!/usr/bin/env bash
set -euo pipefail

uuid='t3-thread-indicator@local'
project_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
install_dir="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid"

mkdir -p "$install_dir"
cp "$project_dir/metadata.json" "$project_dir/extension.js" \
    "$project_dir/stylesheet.css" "$install_dir/"

if gnome-extensions info "$uuid" >/dev/null 2>&1; then
    gnome-extensions enable "$uuid"
else
    enabled=$(gsettings get org.gnome.shell enabled-extensions)
    if [[ $enabled != *"'$uuid'"* ]]; then
        enabled="${enabled%]}"
        [[ $enabled == "[" ]] || enabled+=", "
        gsettings set org.gnome.shell enabled-extensions "${enabled}'$uuid']"
    fi
fi

echo "Installed and enabled: $uuid"
echo "A newly installed extension appears after the next login."
