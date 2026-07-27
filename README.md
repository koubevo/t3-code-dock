# T3 Thread Indicator

Tiny GNOME 46 panel extension showing whether T3 Code is working or waiting for
your review. Clicking a worker reveals T3 Code.

## Safety

- Read-only: runs fixed `/usr/bin/ps` arguments every two seconds and inspects
  the current user's `/proc` file descriptors to detect an active Codex turn.
- Local-only: no HTTP, sockets, telemetry, tokens, prompts, or Codex API calls.
- It cannot start an agent or consume model tokens.
- The process output is parsed in memory and never written to disk.

## Install

```bash
./install.sh
```

Log out and back in once after the first installation. The extension then starts
automatically with GNOME after login. To disable it:

```bash
gnome-extensions disable t3-thread-indicator@local
```

## MVP limitation

T3 Code currently exposes no desktop deep-link handled by its second-instance
listener, so clicking reveals the app rather than navigating to a specific chat.
Finished notifications are cleared when the T3 Code window receives focus.
