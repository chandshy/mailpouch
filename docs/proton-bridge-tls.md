# Proton Bridge — TLS Reference

## How Bridge TLS Works

Proton Bridge acts as a local TLS termination proxy. It presents a self-signed TLS certificate to email clients for the IMAP and SMTP connections on localhost. This certificate is generated automatically by Bridge on first run and is unique per Bridge installation.

Because the certificate is self-signed (not issued by a public Certificate Authority), email clients and Node.js TLS libraries will reject it by default unless the certificate is explicitly trusted or validation is disabled.

Bridge itself uses proper CA-signed certificates and certificate pinning for its outbound connections to Proton's servers (api.protonmail.ch). The self-signed cert only applies to the local IMAP/SMTP listener.

## Exporting the Certificate

### Via Bridge GUI

1. Open the Bridge application
2. Navigate to **Settings** (or Help menu depending on version) → **Advanced settings** → **Export TLS certificates**
   - Some versions: Settings → Help → Export TLS Certificate
3. Click **Export**
4. Choose a save location
5. Bridge saves:
   - **macOS / Linux**: `cert.pem` (X.509 public certificate, PEM) and `key.pem` (private key, PEM)
   - **Windows (Bridge v3.27.3+)**: `cert.cer` only (PEM-encoded X.509 public certificate with `CN=Proton Mail Bridge`, `IsCA: false`, no `key.pem`). Older Windows versions exported `cert.pem` + `key.pem`.

### Via Bridge CLI (Linux/headless)

On Linux with headless Bridge:
```bash
bridge --cli
# then from the Bridge CLI prompt:
cert install    # installs to system trust store (macOS)
# OR
# export via the interactive menu
```

## cert.pem / cert.cer vs key.pem

| File | Contents | Used by |
|------|----------|---------|
| `cert.pem` / `cert.cer` | X.509 public certificate in PEM format (`cert.cer` on Windows Bridge v3.27.3+) | Email clients to verify the Bridge server's identity |
| `key.pem` | Private key corresponding to the certificate (not exported on Windows Bridge v3.27.3+) | Bridge itself only; do NOT share or use in client config |

**For the MCP server (and all IMAP/SMTP clients), only `cert.pem` (or `cert.cer` on Windows) is needed.** The private key (`key.pem`) stays with Bridge and should never be read by email clients.

Load `cert.pem` as a trusted CA certificate in Node.js:
```javascript
const bridgeCert = fs.readFileSync('/path/to/cert.pem');
// Use in TLS options:
tls: { ca: [bridgeCert], minVersion: 'TLSv1.2' }
```

## STARTTLS vs Implicit TLS Per Port

### Default Configuration (STARTTLS)

| Port | Service | TLS Mode |
|------|---------|----------|
| 1025 | SMTP | STARTTLS (connection starts plaintext, upgrades to TLS) |
| 1143 | IMAP | STARTTLS (connection starts plaintext, upgrades to TLS) |

STARTTLS means:
- The initial TCP connection is not encrypted
- Client sends `EHLO` (SMTP) or receives server greeting (IMAP) in cleartext
- Client issues `STARTTLS` (SMTP) or `STARTTLS` capability is advertised in IMAP
- TLS handshake occurs
- All subsequent communication (including authentication) is encrypted

### SSL / Implicit TLS Configuration

When Bridge is configured to use SSL:
| Port | Service | TLS Mode |
|------|---------|----------|
| 1025 | SMTP | Implicit TLS (TLS from first byte) |
| 1143 | IMAP | Implicit TLS (TLS from first byte) |

The ports remain the same by default; the protocol changes.

### Switching TLS Mode

In Bridge: **Settings → Connection settings → Change protocol** → Select STARTTLS or SSL

This change applies to both IMAP and SMTP simultaneously.

## Node.js TLS Configuration

### For STARTTLS (default)

**Nodemailer (SMTP):**
```javascript
nodemailer.createTransport({
  host: '127.0.0.1',
  port: 1025,
  secure: false,         // false = use STARTTLS, not implicit TLS
  requireTLS: true,      // reject connection if STARTTLS unavailable
  tls: {
    ca: [fs.readFileSync('/path/to/cert.pem')],
    minVersion: 'TLSv1.2',
  },
});
```

**imapflow (IMAP):**
```javascript
new ImapFlow({
  host: '127.0.0.1',
  port: 1143,
  secure: false,         // false = use STARTTLS
  tls: {
    ca: [fs.readFileSync('/path/to/cert.pem')],
    minVersion: 'TLSv1.2',
  },
});
```

### For Implicit TLS (SSL)

**Nodemailer (SMTP):**
```javascript
nodemailer.createTransport({
  host: '127.0.0.1',
  port: 1025,
  secure: true,          // true = implicit TLS from connection start
  tls: {
    ca: [fs.readFileSync('/path/to/cert.pem')],
    minVersion: 'TLSv1.2',
  },
});
```

**imapflow (IMAP):**
```javascript
new ImapFlow({
  host: '127.0.0.1',
  port: 1143,
  secure: true,          // true = implicit TLS
  tls: {
    ca: [fs.readFileSync('/path/to/cert.pem')],
    minVersion: 'TLSv1.2',
  },
});
```

## Certificate Path Resolution (MCP Server)

The MCP server (`src/services/simple-imap-service.ts` and `src/services/smtp-service.ts`) handles cert loading with this logic:

1. If `bridgeCertPath` is a directory, look for `cert.pem` inside it, falling back to `cert.cer` (Windows Bridge v3.27.3+) if `cert.pem` is absent
2. If `bridgeCertPath` is a file, use it directly
3. If the file can be read, set `tls.ca = [certContent]` — proper trust without disabling validation
4. If the file cannot be read (stat error, file not found), fail closed unless
   `allowInsecureBridge: true` or `MAILPOUCH_INSECURE_BRIDGE=1` explicitly enables the insecure override
5. If `bridgeCertPath` is empty/not configured, fail closed by default; the same explicit override is
   required to use `rejectUnauthorized: false`

Legacy compatibility exception: when `configVersion` is absent or less than 2 and the connection
has neither a certificate path nor an explicit `allowInsecureBridge` value, `loadConfig()` sets
`allowInsecureBridge: true` to preserve the version-1 behavior. This grandfathering does not apply
when `allowInsecureBridge` is explicitly present or `bridgeCertPath` is non-empty; an explicitly
present empty certificate path still qualifies. Current configurations remain fail-closed until the
operator opts in deliberately. Saving the loaded configuration writes the current schema with the
insecure choice made explicit.

The `insecureTls` flag on both service instances is set to `true` when that explicit override is
active (or when the loader has grandfathered a legacy version-1 config) and certificate validation
is disabled.

## Fallback: Disabling Certificate Validation

For current configurations, when the Bridge certificate cannot be used, the MCP server uses this
fallback only when the operator explicitly sets `allowInsecureBridge: true` or
`MAILPOUCH_INSECURE_BRIDGE=1`. A legacy version-1 config with no certificate and no explicit flag
is the compatibility exception described above:
```javascript
tls: { rejectUnauthorized: false, minVersion: 'TLSv1.2' }
```

This is acceptable in the following circumstances:
- All traffic stays on 127.0.0.1 (loopback, never leaves the machine)
- No other process on the machine is expected to intercept loopback traffic

It is NOT acceptable if:
- Bridge is running on a remote machine or in a Docker container reachable via a network interface
- The deployment environment is shared or untrusted

## Certificate Trust on Different Platforms

### Linux

Option 1 — System-wide trust (Fedora/RHEL/Arch):
```bash
sudo trust anchor --store /path/to/cert.pem
```

Option 2 — Ubuntu/Debian:
```bash
sudo cp /path/to/cert.pem /usr/local/share/ca-certificates/proton-bridge.crt
sudo update-ca-certificates
```

Option 3 — Node.js only (no system install needed):
Pass the cert via `tls.ca` option as shown above. This is the approach the MCP server uses and requires no elevated privileges.

### macOS

Option 1 — Bridge installs automatically in some versions:
```bash
# From Bridge CLI:
cert install
```

Option 2 — Manual keychain trust:
1. Double-click `cert.pem` to open Keychain Access
2. Find the certificate under "login" keychain
3. Right-click → Get Info → Trust → Set "Always Trust"

Option 3 — Node.js only:
Pass via `tls.ca` as above.

### Windows

Option 1 — Bridge native installer (v3.27.3+, `BRIDGE-719`/`BRIDGE-720`) or manual import to Windows Certificate Store:
1. Approve Bridge's certificate installation prompt (or double-click `cert.cer` / `cert.pem` → "Install Certificate" → "Local Machine" → "Trusted Root Certification Authorities")

Option 2 — Node.js only:
Pass via `tls.ca` (`bridgeCertPath`) as above. MailPouch accepts both `cert.pem` and Bridge v3.27.3's `CA:FALSE` `cert.cer` export. Note: Node.js on Windows does NOT automatically use the Windows certificate store (unlike browsers), so even if Bridge installs the cert into the Windows Root store, you still need to pass it via `tls.ca` for Node.js applications.

## Known TLS Issues

### 1. `hostname/IP does not match certificate's altnames`

**Error**: `Error: Hostname/IP does not match certificate's altnames: IP: 127.0.0.1 is not in the list`

**Cause**: The certificate was issued for a different hostname. This can occur when Bridge is running on a remote host (e.g., in Docker) and the client connects via a non-loopback IP.

**Fix**: The Bridge cert is issued for `127.0.0.1`. Connect via `127.0.0.1`, not a hostname. If running in Docker/remote, either use `rejectUnauthorized: false` or generate a new Bridge cert after configuring the correct hostname.

### 2. Certificate Expiry

Bridge certificates do not expire automatically in short periods, but if Bridge regenerates its certificate (e.g., after a reset), the old exported `cert.pem` will no longer be valid. You will need to re-export the certificate.

**Symptom**: `CERT_HAS_EXPIRED` or `certificate has expired` errors after Bridge update or reset.

### 3. macOS Certificate Warning on Install

macOS may show a warning when Bridge's certificate is being installed into the keychain. This is expected behavior — the certificate is legitimate but self-signed. Proton provides guidance at https://proton.me/support/macos-certificate-warning.

### 4. Bridge v3.21.2 Enhanced Validation

As of Bridge v3.21.2 (July 2025), Bridge enhanced security by preventing potentially invalid certificates from being accepted on the Bridge side. This affects what certificates Bridge will accept from upstream (Proton's own servers), not the client-facing self-signed certificate.

### 5. Node.js Does Not Use OS Certificate Store

Unlike browsers, Node.js maintains its own certificate bundle (`require('tls').rootCertificates`). Installing the Bridge cert into the OS trust store does NOT automatically make Node.js trust it. Always pass the cert explicitly via `tls.ca` in Node.js applications.

## TLS Configuration Summary for MCP Server

The MCP server's `bridgeCertPath` config option accepts:
- A path to the `cert.pem` file directly (e.g., `~/.config/protonmail/bridge/cert.pem`)
- A path to the directory containing `cert.pem` (the MCP server will append `/cert.pem` automatically)
- Empty string or omitted → current configurations fail closed by default; `allowInsecureBridge: true` or `MAILPOUCH_INSECURE_BRIDGE=1` is required to opt into `rejectUnauthorized: false`. Legacy version-1 configurations with no certificate and no explicit flag are grandfathered into insecure mode by `loadConfig()` for compatibility.

The same certificate is used for both IMAP and SMTP connections.

## Sources

- https://proton.me/support/comprehensive-guide-to-bridge-settings
- https://proton.me/support/bridge-ssl-connection-issue
- https://proton.me/support/macos-certificate-warning
- https://proton.me/support/apple-mail-certificate
- https://proton.me/blog/bridge-security-model
- https://man.sr.ht/~rjarry/aerc/providers/protonmail.md
- https://forum.vivaldi.net/topic/73562/starttls-support-proton-bridge
- https://github.com/shenxn/protonmail-bridge-docker/issues/43
