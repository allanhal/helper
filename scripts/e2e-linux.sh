#!/bin/bash
# Runs scripts/e2e.mjs on Linux with virtual speakers and a virtual mic. For CI and containers.
#   bash scripts/e2e-linux.sh <executable> [folder for screenshots]
set -e
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-$(mktemp -d)}"
pulseaudio --check 2>/dev/null || pulseaudio --start --exit-idle-time=-1
pactl load-module module-null-sink sink_name=speakers >/dev/null
pactl load-module module-null-sink sink_name=voice >/dev/null
pactl load-module module-remap-source source_name=mic master=voice.monitor >/dev/null
pactl set-default-sink speakers
pactl set-default-source mic
espeak-ng -v en-us -s 140 -w /tmp/voice.wav "The next meeting is on Friday morning."
export E2E_MIC_SINK=voice E2E_MIC_SPEECH=/tmp/voice.wav
exec dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" node "$(dirname "$0")/e2e.mjs" "$@"
