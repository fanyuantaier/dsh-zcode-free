import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

/**
 * ZCode local credential discovery.
 *
 * The ZCode desktop client (v3.x) stores every secret in
 * ~/.zcode/v2/credentials.json encrypted as:
 *
 *   enc:v1:<iv.b64url>.<authTag.b64url>.<ciphertext.b64url>
 *
 * AES-256-GCM with a key derived as sha256(seed), where seed is
 *
 *   ZCODE_CREDENTIAL_SECRET   if set, otherwise
 *   "zcode-credential-fallback:<platform>:<homedir>:<username>"
 *
 * Recovered from the bundled client build (two identical copies of the same
 * module), verified against this machine's file. No server round-trip is
 * involved: the seed is machine-local and never leaves the box.
 */

export const ENC_PREFIX = 'enc:v1:';
export const ENC_ALGO = 'aes-256-gcm';
export const ENC_IV_LEN = 12;
export const ENC_TAG_LEN = 16;
export const SECRET_ENV = 'ZCODE_CREDENTIAL_SECRET';
export const APP_VERSION_FALLBACK = '3.14.3';

/** True when a version string is the full four-segment build the gateway wants. */
export function isFullBuildVersion(version) {
  return typeof version === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(version.trim());
}

export function credentialSecretSeed(env = process.env) {
  if (env[SECRET_ENV] && env[SECRET_ENV].trim().length > 0) return env[SECRET_ENV];
  let username = 'unknown';
  try { username = os.userInfo().username; } catch { /* keep unknown */ }
  return 'zcode-credential-fallback:' + os.platform() + ':' + os.homedir() + ':' + username;
}

export function deriveCipherKey(seed) {
  return crypto.createHash('sha256').update(seed).digest();
}

/** Decrypt one enc:v1: value. Passes through anything else unchanged. */
export function decryptZcodeValue(value, opts = {}) {
  if (typeof value !== 'string') return value;
  if (!value.startsWith(ENC_PREFIX)) return value;
  const seed = opts.seed ?? credentialSecretSeed(opts.env ?? process.env);
  const key = deriveCipherKey(seed);
  const parts = value.slice(ENC_PREFIX.length).split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || parts[2] === undefined) {
    throw new Error('ZCode ciphertext shape invalid (expected 3 base64url segments)');
  }
  const [iv, tag, ct] = parts;
  const decipher = crypto.createDecipheriv(ENC_ALGO, key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
}

export function zcodeHome(env = process.env) {
  if (env.ZCODE_HOME && env.ZCODE_HOME.trim().length > 0) return env.ZCODE_HOME;
  return path.join(os.homedir(), '.zcode');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Version of the installed ZCode desktop executable.
 *
 * The upstream free-plan gateway keys on `x-zcode-app-version` and silently
 * degrades to an empty envelope (`{"code":0,"msg":"","logid":...}` - HTTP
 * 200, no content, no usage) when the version is stale or truncated. A
 * partial version such as "4.0.0" is rejected as well: only the full
 * four-segment build number the desktop sends is accepted. Verified against
 * 4.0.0.10870 (works) versus 4.0.0 / 3.14.5 / 0.0.0-dev (empty envelope)
 * and 3.14.5 with a wrong release channel (explicit 3012 "This client is not
 * supported").
 */
function versionFromExecutable(env = process.env) {
  const candidates = [];
  if (env.ZCODE_EXE_PATH && env.ZCODE_EXE_PATH.trim().length > 0) candidates.push(env.ZCODE_EXE_PATH);
  candidates.push('D:/ZCode/ZCode.exe');
  candidates.push(path.join(env.LOCALAPPDATA || '', 'Programs', 'ZCode', 'ZCode.exe'));
  candidates.push(path.join(env.ProgramFiles || '', 'ZCode', 'ZCode.exe'));
  for (const candidate of candidates) {
    const dir = path.dirname(candidate);
    // The Electron app keeps its own app version in the asar package.json.
    const fromAsar = versionFromAsar(path.join(dir, 'resources', 'app.asar'));
    if (fromAsar) return fromAsar;
    // The four-segment build number the gateway expects lives in the Windows
    // PE version resource (ProductVersion 4.0.0.10870). Node has no built-in
    // reader for it, so ask PowerShell once and cache the answer.
    const fromPe = versionFromPeResource(candidate);
    if (fromPe) return fromPe;
  }
  return undefined;
}

const peVersionCache = new Map();

/**
 * Read ProductVersion from a PE version resource via PowerShell.
 *
 * Result is cached per path: the installed desktop does not change under a
 * running bridge, and spawning PowerShell per request would be wasteful.
 */
function versionFromPeResource(exePath) {
  if (peVersionCache.has(exePath)) return peVersionCache.get(exePath);
  let result;
  try {
    const script = "(Get-Item -LiteralPath " + JSON.stringify(exePath) + ").VersionInfo.ProductVersion";
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
    });
    const value = String(out || '').trim().split(/\r?\n/).pop().trim();
    result = isFullBuildVersion(value) ? value : undefined;
  } catch {
    result = undefined;
  }
  peVersionCache.set(exePath, result);
  return result;
}

/**
 * Read `version` from the root package.json inside an Electron asar archive.
 *
 * Layout (verified against the ZCode 4.0.0.10870 asar):
 *   0..3   pickle size (4)
 *   4..7   header size incl. pickle prefix (4)
 *   8..11  JSON header size (4)
 *   12..15 JSON header size minus 4 (4)
 *   16..   JSON header, immediately followed by the file contents
 * File bodies live at 16 + jsonHeaderSize + entry.offset.
 */
function versionFromAsar(asarPath) {
  try {
    if (!fs.existsSync(asarPath)) return undefined;
    const fd = fs.openSync(asarPath, 'r');
    try {
      const head = Buffer.alloc(16);
      fs.readSync(fd, head, 0, 16, 0);
      const jsonSize = head.readUInt32LE(8);
      if (!Number.isFinite(jsonSize) || jsonSize <= 0 || jsonSize > 64 * 1024 * 1024) return undefined;
      const raw = Buffer.alloc(jsonSize + 16);
      fs.readSync(fd, raw, 0, jsonSize + 16, 0);
      const text = raw.toString('utf8');
      const start = text.indexOf('{');
      const end = text.lastIndexOf('}');
      if (start < 0 || end <= start) return undefined;
      const header = JSON.parse(text.slice(start, end + 1));
      const entry = header.files && header.files['package.json'];
      if (!entry || !entry.size) return undefined;
      const content = Buffer.alloc(entry.size);
      fs.readSync(fd, content, 0, entry.size, 16 + jsonSize + Number(entry.offset));
      // Electron writes the root package.json as JSONL: one "key": value per
      // line, without the surrounding braces.
      const lines = content.toString('utf8').split('\n');
      for (const line of lines) {
        const match = /^\s*"(version|buildNumber)"\s*:\s*"([^"]+)"/.exec(line);
        if (match && isFullBuildVersion(match[2])) return match[2];
      }
      return undefined;
    } finally {
      fs.closeSync(fd);
    }
  } catch { return undefined; }
}

/**
 * Highest semver-looking version directory under the v2 provider runtime.
 *
 * Only used as a fallback: the desktop now ships its runtime under a
 * `0.0.0-dev` directory, which sorts below the real historical versions and
 * would otherwise pin the bridge to a stale build.
 */
function versionFromRuntime(home) {
  const root = path.join(home, 'v2', 'runtime', 'provider');
  try {
    const platforms = fs.readdirSync(root);
    const found = [];
    for (const platform of platforms) {
      for (const v of fs.readdirSync(path.join(root, platform))) {
        const m = /^(\d+\.\d+\.\d+\.\d+)$/.exec(v);
        if (m) found.push(m[1]);
      }
    }
    if (found.length > 0) {
      found.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      return found[0];
    }
  } catch { /* no runtime dir */ }
  return undefined;
}

/** Find the persisted device id the desktop registered. */
function deviceMidFrom(home, env = process.env) {
  if (env.ZCODE_DEVICE_MID && env.ZCODE_DEVICE_MID.trim().length > 0) return env.ZCODE_DEVICE_MID;
  const candidates = [
    ['onboarding', path.join(home, 'v2', 'onboarding-record.json'), 'deviceMid'],
    ['telemetry', path.join(home, 'v2', 'telemetry-state.json'), 'deviceMid'],
    ['session', path.join(home, 'session.json'), 'deviceMid'],
    ['config', path.join(home, 'config.json'), 'deviceMid'],
  ];
  for (const [source, file, field] of candidates) {
    const record = readJson(file);
    if (record && typeof record[field] === 'string' && record[field].length > 0) {
      return { value: record[field], source };
    }
  }
  return undefined;
}

/**
 * Resolve a usable ZCode login for the free plan.
 *
 * Returns { zcode_jwt, device_mid, app_version, user } or null.
 * Precedence: ZCODE_JWT env > local encrypted store.
 */
export function discoverZcodeCredential(env = process.env) {
  const home = zcodeHome(env);
  const store = readJson(path.join(home, 'v2', 'credentials.json')) ?? {};
  const device = deviceMidFrom(home, env);
  const app_version =
    env.ZCODE_APP_VERSION && env.ZCODE_APP_VERSION.trim().length > 0
      ? env.ZCODE_APP_VERSION.trim()
      : versionFromExecutable(env) ?? versionFromRuntime(home) ?? APP_VERSION_FALLBACK;

  let jwt;
  let jwtSource;
  if (env.ZCODE_JWT && env.ZCODE_JWT.trim().length > 0) {
    jwt = env.ZCODE_JWT.trim();
    jwtSource = 'env:ZCODE_JWT';
  } else {
    for (const key of Object.keys(store)) {
      const lower = key.toLowerCase();
      if (lower.includes('zcode') && lower.includes('jwt')) {
        try {
          const value = decryptZcodeValue(store[key], { env });
          if (typeof value === 'string' && value.split('.').length === 3) {
            jwt = value;
            jwtSource = 'store:' + key;
            break;
          }
        } catch { /* try the next key */ }
      }
    }
  }

  if (!jwt) return null;
  if (!device) {
    return {
      error: 'No device id found for the stored ZCode login (looked at onboarding-record.json, telemetry-state.json). Set ZCODE_DEVICE_MID.',
      zcode_jwt: jwt,
      device_mid: '',
      app_version,
      jwt_source: jwtSource,
    };
  }

  let user;
  const userInfoKey = Object.keys(store).find((k) => k.toLowerCase().includes('user_info'));
  if (userInfoKey) {
    try { user = JSON.parse(decryptZcodeValue(store[userInfoKey], { env })); } catch { /* ignore */ }
  }

  return {
    zcode_jwt: jwt,
    device_mid: device.value,
    app_version,
    jwt_source: jwtSource,
    device_source: device.source,
    user,
  };
}

export default { discoverZcodeCredential, decryptZcodeValue, credentialSecretSeed, zcodeHome };
