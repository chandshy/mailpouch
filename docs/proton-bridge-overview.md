# Proton Bridge — Technical Overview

## What Proton Bridge Is

Proton Bridge is a desktop application that acts as a local email proxy between standard email clients (which use IMAP/SMTP) and the Proton Mail backend (which uses end-to-end encryption via its proprietary API). Without Bridge, Proton Mail's encryption model is incompatible with standard email clients; Bridge handles the cryptographic layer transparently.

When Bridge starts, it:
1. Authenticates to the Proton Mail API using the Secure Remote Password (SRP) protocol
2. Downloads and decrypts the user's PGP private keys into memory
3. Starts a local IMAP server (default port 1143) for email reading
4. Starts a local SMTP server (default port 1025) for email sending
5. Serves a GUI (or headless CLI on Linux) for management

All IMAP/SMTP traffic stays on the loopback interface (127.0.0.1). Messages are decrypted on-demand when fetched via IMAP; messages sent via SMTP are encrypted before leaving the device. PGP private keys are never written to disk — they live in Bridge's memory only.

## Supported Protocols

| Protocol | Supported | Notes |
|----------|-----------|-------|
| IMAP4rev1 | Yes | Default port 1143; STARTTLS by default; switchable to implicit TLS (SSL) |
| SMTP | Yes | Default port 1025; STARTTLS by default; switchable to implicit TLS (SSL) |
| POP3 | No | Explicitly unsupported. Proton recommends using Bridge's IMAP instead. |

## Default Ports

| Service | Default Port | Protocol |
|---------|-------------|----------|
| IMAP | 1143 | IMAP4rev1 with STARTTLS (or SSL depending on setting) |
| SMTP | 1025 | SMTP with STARTTLS (or SSL depending on setting) |

These ports were chosen to avoid conflicts with standard IMAP (143) and SMTP (25/587) ports, which typically require root/admin privileges. If another application already uses these ports, Bridge can be configured to use alternative ports (e.g. 1144, 1026) via Settings → Advanced settings → Default ports.

## Architecture

```
Email Client (Thunderbird, MCP server, etc.)
    |
    | IMAP (port 1143) / SMTP (port 1025)
    | TLS with self-signed certificate
    |
Proton Bridge (local daemon, 127.0.0.1)
    |
    | HTTPS + Proton API
    | TLS with certificate pinning
    |
Proton Mail Servers (api.protonmail.ch)
```

Bridge communicates upstream via HTTPS with certificate pinning — it will refuse to connect if an untrusted intermediary is detected (MITM protection). Locally it presents a self-signed TLS certificate that it generates on first run.

The internal implementation (open source at https://github.com/ProtonMail/proton-bridge) uses:
- **Go** for the core IMAP/SMTP server logic
- **Gluon** library for the IMAP server implementation
- **SQLite** (via Gluon) for per-address local message metadata and UID mappings
- **gopenpgp** for on-demand PGP decryption of fetched messages
- **gRPC** for communication between the bridge daemon and its GUI

## Authentication Methods

### Bridge Password
The primary authentication method for local IMAP/SMTP connections. This is a randomly generated password that Bridge creates and stores in the OS keychain. It is completely separate from the user's Proton Mail login password and never leaves the user's machine. This is the password to use in the MCP server's `password` config field.

### SMTP Token (Direct Submission)
An alternative for SMTP-only use cases (bypasses Bridge entirely). Available to paid Proton Mail users with custom domain addresses. Generated in Proton Mail web interface under Settings → All settings → IMAP/SMTP → SMTP tokens. Uses the direct Proton SMTP relay at `smtp.protonmail.ch:587`. This is NOT the same as the Bridge password and is used only when connecting directly to Proton's servers rather than to a local Bridge instance.

### Proton Login Password
Never used for IMAP/SMTP authentication. Proton explicitly states: "Your Proton Mail login or mailbox passwords will not work with SMTP, and you should never use them with third-party clients."

## TLS Modes

Bridge supports two TLS modes, switchable in its settings:

**STARTTLS (default)**
- Connection starts unencrypted, then upgrades to TLS via the STARTTLS command
- Used on ports 1025 (SMTP) and 1143 (IMAP) by default
- Nodemailer: `secure: false`, `requireTLS: true`
- imapflow: `secure: false`

**Implicit TLS (SSL)**
- Connection is TLS from the first byte
- Used when the setting is switched to "SSL" in Bridge
- Typically uses different ports when in SSL mode (the ports can be reconfigured)
- Nodemailer: `secure: true`
- imapflow: `secure: true`

## TLS Certificate

Bridge generates a self-signed TLS certificate on first run. Because this is self-signed and not issued by a public CA, email clients and Node.js HTTPS/TLS libraries will reject it by default with a certificate validation error.

Options for handling this:
1. **Export and trust the certificate** (recommended): Settings → Advanced settings → Export TLS certificates saves `cert.pem` and `key.pem` to a chosen directory. Load `cert.pem` as a trusted CA in Node.js via `tls: { ca: [certContents] }`.
2. **Disable certificate validation** (insecure fallback): `tls: { rejectUnauthorized: false }`. Acceptable only on localhost since the traffic never leaves the machine, but it removes protection against local MITM attacks.

On macOS, installing the certificate in the system keychain is recommended. On Linux, the certificate can be installed system-wide with `sudo trust anchor --store ~/.config/protonmail/bridge/cert.pem` (on systems supporting this command).

## Combined Mode vs Split Mode

### Combined Mode (default)
All addresses on the Proton account share a single IMAP mailbox. All email for all addresses (primary + aliases) appears in the same Inbox, Sent, etc. A single IMAP login credential grants access to all addresses. Sending can use different From addresses but they share the same IMAP account.

### Split Mode
Each address gets its own IMAP account with separate credentials and separate mailbox folders. Must be configured per-address in Bridge. Required for Outlook users who need to send from multiple distinct addresses.

MailPouch supports multiple configured Bridge accounts. Each account has its own credentials and
IMAP/SMTP service instances, and tools can target a specific account with `account_id`. Within
each Bridge account, combined mode shares one mailbox across its addresses, while split mode
provides separate credentials and mailbox folders per address.

## Supported Client Configurations

Officially tested clients:
- Mozilla Thunderbird
- Microsoft Outlook (Windows, macOS)
- Apple Mail

Any client supporting IMAP4rev1 and SMTP with STARTTLS or SSL will work. The key requirement is accepting the self-signed certificate (either by trusting it or disabling validation).

## Credential Storage Architecture

Bridge stores credentials in the OS keychain:
- **Windows**: Windows Credentials Manager
- **macOS**: macOS Keychain
- **Linux**: `secret-service` freedesktop.org API (Gnome Keyring, `oo7` added in Bridge v3.27.2, or `pass`)

The Bridge password (for local IMAP/SMTP) and refresh tokens are stored in the keychain. PGP private keys exist in memory only and are re-derived from the server on each Bridge startup.

## Platform-Specific Config Directories

| Platform | Path |
|----------|------|
| Windows | `%APPDATA%\protonmail\bridge-v3` |
| macOS | `~/Library/Application Support/protonmail/bridge-v3` |
| Linux | `~/.config/protonmail/bridge-v3` (or `$XDG_CONFIG_HOME/protonmail/bridge-v3`) |

## Key Operational Characteristics

- Bridge must be running for IMAP/SMTP to function; there is no "standalone" IMAP mode
- Initial sync can take a long time on large mailboxes (Bridge downloads and indexes all messages)
- Subsequent starts are fast because messages are cached locally in the Gluon SQLite database
- Bridge polls the Proton API every ~20 seconds for upstream events; separately, MailPouch keeps
  an IMAP IDLE watcher per configured account for `INBOX` change notifications and cache invalidation
- Bridge requires a paid Proton Mail subscription; free accounts cannot use Bridge

## Supported Bridge Versions

mailpouch tracks **Bridge v3.27.x (Queshuachaca)** (latest stable `v3.27.3`, released 2026-12-18). Live `safe-bridge` E2E verification (`npm run test:e2e:bridge:safe`, **9/9 passing**, `321.24 s`) was verified against **Bridge v3.27.2 (Queshuachaca)** on `2026-12-26`, confirming the `remove_label` survival invariant under `BRIDGE-615`. The IMAP/SMTP protocol surface has been stable across the v3.20–v3.27 series, so older v3.20+ installs continue to work, with these Bridge-side behaviour changes worth noting:

- **Windows TLS cert installer & `cert.cer`-only export (v3.27.3, 2026-12-18)** — `BRIDGE-719`/`BRIDGE-720` added native Windows user Root-store installation and changed Windows **Export TLS certificates** to emit `cert.cer` only (`CN=Proton Mail Bridge`, `IsCA: false`, no `key.pem`). MailPouch resolves both `cert.pem` and `cert.cer` and accepts `CA:FALSE` pinned certs; Node.js still requires `bridgeCertPath` even when the cert is installed in the Windows Root store.
- **`oo7` Linux keyring support (v3.27.2, 2026-11-06)** — `BRIDGE-699` added `oo7` support via the `secret-service` D-Bus API.
- **Sync-state & RFC 3501 / parser hardening (v3.26.0–v3.27.1, Aug–Sep 2026)** — `BRIDGE-644` (sync-state corruption recovery + forced fsync), `BRIDGE-616` (maximum MIME structure depth), `BRIDGE-627` (RFC 3501 `body-fld-enc`/`body-fld-param` compliance), `BRIDGE-582` (RFC 3501 `nil` for empty address lists), `BRIDGE-563` (bounded Gluon RFC parser CPU/memory), `BRIDGE-561` (cancelled request status fix), `BRIDGE-615` (chunked `RemoveMessagesFromMailbox` — `remove_label` survival invariant verified live on Bridge v3.27.2 on 2026-12-26), and June–August 2026 security patches.

- **Security patches (v3.25.0, 2026-06-01)** — Bridge ships "patch vulnerabilities for March 2026" (BRIDGE-483) and sanitises attachment filenames in user debug mode (BRIDGE-512). Proton flags this release as strongly recommended. Note that Bridge self-updates independently of the OS package manager, so `dpkg`/`rpm` version output can lag badly behind the running binary — always confirm with `protonmail-bridge --version`.
- **MIME boundary generation is now stochastic (v3.25.0, BRIDGE-548)** — Bridge randomises MIME boundaries when building messages. Nothing in mailpouch keys off boundary strings, but any future logic that fingerprints or dedupes on raw MIME structure must not assume boundaries are stable across builds of the same message.
- **IMAP connection limiting (added in v3.24.0, 2026-03-30)** — Bridge now supports capping concurrent IMAP sessions. mailpouch uses a single persistent connection per account plus IDLE, so the default limit is not expected to bite, but a future Bridge tightening of the default could surface as "too many connections" rejections on heavy concurrent usage.
- **Label endpoint mapping (v3.23.0 → v3.24.1, March–April 2026)** — Bridge changed how it translates IMAP label-folder operations (`UID COPY` into `Labels/<name>`, `UID STORE \Deleted` against a label folder) into upstream Proton API calls. v3.23.0 stopped calling the unlabel endpoint when moving between folders; BRIDGE-485 (v3.24.0) separated expunge-from-old-location from the unlabelling logic; BRIDGE-488 (v3.24.0) reverted `RemoveFromMailbox` to its pre-3.23.0 behaviour; BRIDGE-522 (v3.24.1) restored the old unlabel endpoint behind a feature flag.

  **Why this matters:** `remove_label` / `bulk_remove_label` are implemented as `\Deleted` + `EXPUNGE` against the `Labels/<name>` mailbox. That is only non-destructive because Bridge maps an expunge from a label mailbox to "remove this label", not "delete this message". If that mapping ever flips, unlabelling becomes a permanent delete.

  **Verified empirically on Bridge v3.25.0 (2026-07-30):** labelled a message, unlabelled it, and confirmed it was detached from `Labels/<name>` while surviving in its source folder. The invariant holds today. It is now guarded by the `remove_label detaches the label and leaves the message alive in its source folder` case in `test/e2e/scenarios/safe-bridge.e2e.test.ts` — **bridge-lane only**, because a Greenmail `Labels/` mailbox is an ordinary folder where a genuinely destructive expunge would pass an "it left the label" assertion just as happily. Re-run the safe-bridge lane when upgrading Bridge.

If a user reports a Bridge version older than v3.20 it is worth checking the upstream changelog at <https://github.com/ProtonMail/proton-bridge/blob/master/Changelog.md> before debugging — some IMAP-side bugs (notably Drafts→Trash deletion, expunge-from-old-locations) were fixed in the v3.23–v3.24 window.

## Sources

- https://proton.me/support/port-already-occupied-error
- https://proton.me/support/comprehensive-guide-to-bridge-settings
- https://proton.me/support/bridge-ssl-connection-issue
- https://proton.me/blog/bridge-security-model
- https://github.com/ProtonMail/proton-bridge
- https://deepwiki.com/ProtonMail/proton-bridge/1-overview
- https://proton.me/support/difference-combined-addresses-mode-split-addresses-mode
