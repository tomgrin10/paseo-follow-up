312. **Daemon clients use the local credential** (`daemon-clients-use-the-local-credential`). Every `DaemonClient`
   Follow-up builds (the worker, the standalone bridge, the update watchdog's install and move via `jobClientOptions`)
   takes its address, WebSocket and auth from `daemonAccess` (`server/daemon-url.mjs`). First, as Paseo's CLI does,
   the owner socket: when the home's `paseo.pid` covers the address being dialled (the rule below), is live as
   Paseo's `isPidLockOwnerRunning` judges it (a positive integer pid that is running, a `startedAt` from this boot, or
   on Linux a matching `bootId`) and records an `ownerEndpoint` (an absolute socket path or a `\\.\pipe\` name),
   the client dials it instead, with no credential at all; Paseo admits the user's own connection there as owner.
   A lock with a listener and a `serverId` but no `ownerEndpoint` comes from a supervisor up to 0.21.6 kept running
   through an in-place upgrade; its 0.22 worker publishes the socket in `worker-owner-endpoint.json`, used as Paseo's
   `withWorkerOwnerEndpoint` does: only when the record names that supervisor's pid and `serverId` and its own pid is
   running and stamped during this boot (2026-12-21: without it, such an upgrade left every client on "Password
   required" until Paseo restarted).
   The path is dialled literally, as Paseo's own client does (`ws://localhost/ws` over `net.connect(path)`), never
   through a `ws+unix` URL, which `ws` re-parses (a pipe name is an invalid URL; a space dials `%20`; a colon cuts the
   path). Only the `ws` package can dial it, so a client without one keeps the listener. Passwords are read only when
   the owner socket doesn't apply (`daemonPasswords`), so a missing `PASEO_PASSWORD_FILE` can't block it. A stale lock
   (a dead pid, another boot) never redirects a client. Paseo 0.22+ publishes that socket, stops writing the token below
   and admits only a password over TCP (2026-12-21: on Paseo 0.22.1 with `daemon.auth.password` set, every Follow-up
   client failed with "Password required"). Otherwise auth comes from `daemonAuth`, in this order: an explicit password (`PASEO_PASSWORD`,
   `PASEO_PASSWORD_FILE`), then `$PASEO_HOME/local-credential`, then the legacy `~/paseo-hub/secrets/daemon-password`,
   so a stale legacy file never shadows a working token. The token is read at each connect and sent only while that
   home's `paseo.pid` says its daemon listens at the address being dialled (`localCredentialFor`), stricter than
   Paseo's `normalizeLoopbackToLocalhost` because another process can own the same port elsewhere. TCP matches only a
   numeric host in the same family: itself, or `0.0.0.0` for `127.0.0.1` and `::` for `::1` (no hostname, no
   cross-family); ports compare by value (ws's default is 80; `wss` never matches). A socket matches only the absolute
   path the lock records, taken literally, and only when the path `ws` dials (it re-parses the URL, the dialled `~`
   expanded to the user's home) is that path. A changed `daemon.listen`, a blank, relative or missing lock, a bare
   number (Paseo writes TCP as host:port, so that's a relative socket's name) or a `PASEO_DAEMON_URL` elsewhere gets
   no token. Paseo rewrites the token at every start and deletes it at stop, and
   each connect re-reads it, so the next connection picks up a rotated token; a token that is stale while Paseo runs
   (an old file restored) shadows the legacy file until the file changes or Paseo restarts. The watchdog's job carries
   only the home (`auth`), no password field and never the token: the watchdog reads the passwords from the
   environment it inherits (a `PASEO_DAEMON_URL` is carried as set, userinfo included), and `daemonOptions` carries no auth, so the owner socket is looked up again at each connect. Guarded by `tests/daemon-clients.test.ts` (the hello the worker, the generated
   bridge, the install and the move each send, on their own listener or the owner socket, across the listener, owner
   socket (at a path with a space and a colon), the worker's published owner socket, stale-lock and password cases; `daemonAccess`'s and
   `daemonPasswords`' own cases, including what `ws` is handed for a pipe; the sweep of every `DaemonClient` the
   plugin builds).
