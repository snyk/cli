/**
 * Managed machine authentication, end to end.
 *
 * The built CLI runs against a fake token endpoint and API served over HTTPS on the machine's first IPv4 address. The signing daemon is
 * started with the real `snyk signing-service start` command, as the current user. This spec creates a temporary
 * directory under /tmp, writes the service directory inside it, and passes that directory to the CLI and the daemon
 * through INTERNAL_MACHINE_CREDENTIAL_SERVICE_DIR. The test certificate comes from cliv2/cmd/make-cert. Nothing here
 * needs root. Cleanup stops the daemon and removes the temporary directory.
 *
 * Runs on Linux and macOS. It is skipped on Windows, where there is no signing service.
 */
import { ChildProcess, spawn, spawnSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as https from 'https';
import * as path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import { getCliBinaryPath } from '../util/getCliBinaryPath';
import { runCommand } from '../util/runCommand';
import { withFipsEnvIfNeeded } from '../util/fipsTestHelper';
import { getFirstIPv4Address } from '../../acceptance/fake-server';

// A name other than localhost, so the legacy CLI's traffic goes through the CLI's internal proxy as well (localhost
// bypasses it). It needs an IP SAN in the test certificate, which make-cert adds for IP names.
const HOST = getFirstIPv4Address() || '127.0.0.1';

jest.setTimeout(1000 * 60);

const CLIENT_ID = 'managed-machine-test-client';
const MACHINE_USER = 'managed-machine-test-user';
const PAT_USER = 'managed-machine-test-pat-user';
const JWT_BEARER = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const SERVICE_DIR_VAR = 'INTERNAL_MACHINE_CREDENTIAL_SERVICE_DIR';
const CLI_DIR = path.resolve(__dirname, '../../../cliv2');
const REMEDIATION_SENTINELS = [
  'machine credential service unavailable',
  'contact your administrator',
];
const JWT_SHAPE = /eyJ[\w-]+\.[\w-]+\.[\w-]+/;

// The layout of the service directory is known only here. The marker makes the machine managed, and the key file is
// what the daemon signs with. The daemon creates its own runtime entries, so this spec never names them.
const MARKER_NAME = 'managed';
const KEY_FILE_PARTS = ['signing', 'key.json'];

function markerFile(dir: string): string {
  return path.join(dir, MARKER_NAME);
}

function keyFile(dir: string): string {
  return path.join(dir, ...KEY_FILE_PARTS);
}

// The repo's @types/node does not list 'base64url' as a Buffer encoding, so decode it by hand.
function b64urlDecode(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function b64url(value: Buffer | string): string {
  return Buffer.from(value)
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

// The access token the fake returns. It is shaped like a JWT, as a real access token is. An opaque value such as
// 'access_token_value' is not redacted by the CLI's debug log, so the shape matters for the --debug check.
function makeAccessToken(): string {
  const header = b64url(JSON.stringify({ alg: 'ES256', typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({
      sub: MACHINE_USER,
      iat: Math.floor(Date.now() / 1000),
      jti: crypto.randomBytes(12).toString('hex'),
    }),
  );
  const signature = b64url(crypto.randomBytes(32));
  return `${header}.${payload}.${signature}`;
}

const unsupportedReason =
  process.platform === 'win32'
    ? 'the managed machine signing service is Linux and macOS only'
    : undefined;
if (unsupportedReason) {
  console.warn(`managed-machine-auth.spec.ts skipped: ${unsupportedReason}`);
}
const describeWhenSupported = unsupportedReason ? describe.skip : describe;

type TokenExchange = {
  grantType: string | null;
  assertionType: string | null;
  assertion: string;
  accepted: boolean;
};

type ApiCall = {
  path: string;
  authorization: string | undefined;
  accepted: boolean;
};

type Fake = {
  apiUrl: string;
  tokenUrl: string;
  accessToken: string;
  pat: string;
  exchanges: TokenExchange[];
  apiCalls: ApiCall[];
  close: () => Promise<void>;
};

type CliRun = { code: number; output: string; elapsedMs: number };

let root = '';
let serviceDir = '';
let binary = '';
let caPath = '';
let keys: { privateKeyPem: string; publicKey: crypto.KeyObject };
let fake: Fake;
let daemon: ChildProcess | undefined;
let daemonHome = '';
let provisioned = false;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function generateKeys(): {
  privateKeyPem: string;
  publicKey: crypto.KeyObject;
} {
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    privateKeyPem: pair.privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString(),
    publicKey: pair.publicKey,
  };
}

function verifySignature(jwt: string, publicKey: crypto.KeyObject): boolean {
  const parts = jwt.split('.');
  if (parts.length !== 3) return false;
  try {
    const header = JSON.parse(b64urlDecode(parts[0]).toString());
    if (header.alg !== 'ES256') return false;
    return crypto.verify(
      'sha256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      b64urlDecode(parts[2]),
    );
  } catch {
    return false;
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (data += chunk));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  type = 'application/json',
): void {
  res.writeHead(status, { 'content-type': type });
  res.end(JSON.stringify(body));
}

async function startFake(
  tls: { cert: string; key: string },
  publicKey: crypto.KeyObject,
): Promise<Fake> {
  const accessToken = makeAccessToken();
  const pat = `managed-machine-pat-${crypto.randomBytes(16).toString('hex')}`;
  const exchanges: TokenExchange[] = [];
  const apiCalls: ApiCall[] = [];

  const server = https.createServer(
    { cert: tls.cert, key: tls.key },
    (req, res) => {
      readBody(req)
        .then((body) => {
          const url = new URL(req.url ?? '/', 'https://localhost');
          if (req.method === 'POST' && url.pathname === '/oauth2/token') {
            const form = new URLSearchParams(body);
            const grantType = form.get('grant_type');
            const assertionType = form.get('client_assertion_type');
            const assertion = form.get('client_assertion') ?? '';
            const accepted =
              grantType === 'client_credentials' &&
              assertionType === JWT_BEARER &&
              verifySignature(assertion, publicKey);
            exchanges.push({ grantType, assertionType, assertion, accepted });
            if (!accepted) return send(res, 401, { error: 'invalid_client' });
            return send(res, 200, {
              access_token: accessToken,
              token_type: 'Bearer',
              expires_in: 3600,
            });
          }
          if (url.pathname.startsWith('/rest/')) {
            const authorization = req.headers.authorization;
            const isMachine = authorization === `Bearer ${accessToken}`;
            const isPat = authorization === `token ${pat}`;
            const accepted =
              req.method === 'GET' &&
              url.pathname === '/rest/self' &&
              (isMachine || isPat);
            apiCalls.push({ path: url.pathname, authorization, accepted });
            if (!accepted)
              return send(res, 401, {
                errors: [{ status: '401', title: 'unauthorized' }],
              });
            const username = isMachine ? MACHINE_USER : PAT_USER;
            return send(
              res,
              200,
              {
                data: { id: username, type: 'user', attributes: { username } },
              },
              'application/vnd.api+json',
            );
          }
          return send(res, 404, {
            errors: [{ status: '404', title: 'not found' }],
          });
        })
        .catch(() => send(res, 500, { errors: [{ status: '500' }] }));
    },
  );

  // No host, so the server accepts every address, like extra-certs.spec.ts.
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    apiUrl: `https://${HOST}:${port}`,
    tokenUrl: `https://${HOST}:${port}/oauth2/token`,
    accessToken,
    pat,
    exchanges,
    apiCalls,
    close: () =>
      new Promise<void>((resolve) => {
        (
          server as https.Server & { closeAllConnections?: () => void }
        ).closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

// Writes a certificate for HOST with the repo's make-cert helper, into root. It writes tls.crt and tls.key.
function makeTls(): { cert: string; key: string } {
  const result = spawnSync(
    'go',
    ['run', 'cmd/make-cert/main.go', 'tls', root],
    {
      cwd: CLI_DIR,
      encoding: 'utf8',
      env: { ...process.env, SNYK_DNS_NAMES: HOST },
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `make-cert could not create the test certificate: ${result.stderr}`,
    );
  }
  return {
    cert: fs.readFileSync(path.join(root, 'tls.crt'), 'utf8'),
    key: fs.readFileSync(path.join(root, 'tls.key'), 'utf8'),
  };
}

// Creates the service directory the daemon and the CLI both read. The directory is owned by the current user and
// is not writable by group or world, and so are the key directory and the marker. The key file is 0600.
function provisionServiceDir(dir: string, keyJson: string): void {
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const keyDir = path.dirname(keyFile(dir));
  fs.mkdirSync(keyDir, { mode: 0o700 });
  fs.chmodSync(keyDir, 0o700);
  fs.writeFileSync(keyFile(dir), keyJson, { mode: 0o600 });
  writeMarker(dir);
}

function writeMarker(dir: string): void {
  fs.writeFileSync(markerFile(dir), 'managed\n', { mode: 0o644 });
}

// True when the directory holds an entry that is neither a file nor a directory, which is the daemon's runtime
// entry. Its name is not checked here.
function daemonEntryExists(dir: string, depth = 3): boolean {
  for (const name of fs.readdirSync(dir)) {
    const entry = path.join(dir, name);
    const info = fs.lstatSync(entry);
    if (info.isDirectory()) {
      if (depth > 0 && daemonEntryExists(entry, depth - 1)) return true;
    } else if (!info.isFile()) {
      return true;
    }
  }
  return false;
}

// Removes everything this spec created. Synchronous, so it also runs from the process exit hook when the test run
// dies early.
function removeRoot(): void {
  if (root) fs.rmSync(root, { recursive: true, force: true });
}

function killDaemonSync(): void {
  if (!daemon || daemon.pid === undefined) return;
  try {
    process.kill(daemon.pid, 'SIGCONT');
    process.kill(daemon.pid, 'SIGTERM');
  } catch {
    // already gone
  }
}

function exitCleanup(): void {
  killDaemonSync();
  if (provisioned) removeRoot();
}

// The runner's environment minus anything that configures Snyk, so no ambient token, API or service directory leaks
// in, and no proxy, since the fake server is local. The rest passes through (library paths and so on). FIPS runners
// also need OPENSSL_CONF, which withFipsEnvIfNeeded adds like runSnykCLI does; without it the FIPS binary panics at start.
function inheritedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value === undefined ||
      /^(snyk_|internal_|test_snyk|https?_proxy|all_proxy|no_proxy|node_use_env_proxy)/i.test(
        key,
      )
    ) {
      continue;
    }
    env[key] = value;
  }
  delete env.NODE_EXTRA_CA_CERTS;
  return env;
}

async function startDaemon(): Promise<void> {
  daemonHome = fs.mkdtempSync(path.join(root, 'daemon-home-'));
  const logPath = path.join(root, `daemon-${Date.now()}.log`);
  const logFd = fs.openSync(logPath, 'a');
  const child = spawn(binary, ['signing-service', 'start'], {
    env: withFipsEnvIfNeeded({
      ...inheritedEnv(),
      HOME: daemonHome,
      SNYK_DISABLE_ANALYTICS: '1',
      [SERVICE_DIR_VAR]: serviceDir,
    }),
    stdio: ['ignore', logFd, logFd],
  });
  fs.closeSync(logFd);
  daemon = child;
  const deadline = Date.now() + 10_000;
  while (!daemonEntryExists(serviceDir)) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `daemon exited before listening; log: ${fs.readFileSync(logPath, 'utf8')}`,
      );
    }
    if (Date.now() > deadline) {
      throw new Error(`daemon did not start listening within 10 s`);
    }
    await sleep(100);
  }
}

async function stopDaemon(): Promise<void> {
  const child = daemon;
  daemon = undefined;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) =>
    child.once('exit', () => resolve()),
  );
  // SIGCONT first, so a stopped (SIGSTOP) daemon can handle SIGTERM.
  child.kill('SIGCONT');
  child.kill('SIGTERM');
  const killTimer = setTimeout(() => child.kill('SIGKILL'), 5_000);
  await exited;
  clearTimeout(killTimer);
}

function requireDaemon(): ChildProcess {
  if (!daemon) throw new Error('daemon is not running');
  return daemon;
}

// Runs the CLI with an empty environment apart from what the test sets, and a fresh HOME.
async function runCli(
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<CliRun> {
  const home = fs.mkdtempSync(path.join(root, 'home-'));
  const env = withFipsEnvIfNeeded({
    ...inheritedEnv(),
    HOME: home,
    NODE_EXTRA_CA_CERTS: caPath,
    SNYK_API: fake.apiUrl,
    SNYK_DISABLE_ANALYTICS: '1',
    [SERVICE_DIR_VAR]: serviceDir,
    ...extraEnv,
  });
  const started = Date.now();
  const result = await runCommand(binary, args, {
    env,
    cwd: home,
    timeout: 20_000,
  });
  return {
    code: result.code,
    output: `${result.stdout}\n${result.stderr}`,
    elapsedMs: Date.now() - started,
  };
}

function expectNoSecrets(text: string, secrets: string[]): void {
  for (const secret of secrets) {
    expect(text).not.toContain(secret);
  }
  expect(text).not.toMatch(JWT_SHAPE);
}

function expectValidClientAssertion(
  exchange: TokenExchange,
  tokenUrl: string,
): void {
  const [header, claimsPart, signature] = exchange.assertion.split('.');
  expect(signature).toBeDefined();
  expect(JSON.parse(b64urlDecode(header).toString()).alg).toBe('ES256');
  expect(verifySignature(exchange.assertion, keys.publicKey)).toBe(true);

  const claims = JSON.parse(b64urlDecode(claimsPart).toString());
  expect(claims.iss).toBe(CLIENT_ID);
  expect(claims.sub).toBe(CLIENT_ID);
  expect(claims.aud).toBe(tokenUrl);
  const nowSec = Math.floor(Date.now() / 1000);
  expect(claims.exp).toBeGreaterThan(nowSec);
  expect(claims.exp).toBeLessThanOrEqual(nowSec + 600);
  expect(typeof claims.jti).toBe('string');
  expect(claims.jti.length).toBeGreaterThan(0);
}

describeWhenSupported('Managed machine authentication', () => {
  beforeAll(async () => {
    binary = getCliBinaryPath();
    // A short path on purpose: the daemon's paths must fit the platform's length limit, and macOS is the tight one.
    root = fs.mkdtempSync('/tmp/snyk-mm-');
    fs.chmodSync(root, 0o700);
    serviceDir = path.join(root, 'svc');
    provisioned = true;
    process.on('exit', exitCleanup);

    keys = generateKeys();
    const tls = makeTls();
    caPath = path.join(root, 'tls.crt');
    fake = await startFake(tls, keys.publicKey);

    provisionServiceDir(
      serviceDir,
      JSON.stringify({
        version: 1,
        client_id: CLIENT_ID,
        token_urls: [fake.tokenUrl],
        private_key_pem: keys.privateKeyPem,
      }),
    );
  });

  afterAll(async () => {
    try {
      await stopDaemon();
      if (fake) await fake.close();
    } finally {
      provisioned = false;
      process.removeListener('exit', exitCleanup);
      removeRoot();
    }
  });

  beforeEach(async () => {
    fake.exchanges.length = 0;
    fake.apiCalls.length = 0;
    // Scenarios may remove the marker, so put it back before each one.
    if (!fs.existsSync(markerFile(serviceDir))) writeMarker(serviceDir);
    await startDaemon();
  });

  afterEach(async () => {
    await stopDaemon();
  });

  it('authenticates a managed machine with nothing else configured', async () => {
    const first = await runCli(['whoami']);
    expect(first.code).toBe(0);
    expect(first.output).toContain(MACHINE_USER);

    expect(fake.exchanges).toHaveLength(1);
    const [exchange] = fake.exchanges;
    expect(exchange.accepted).toBe(true);
    expect(exchange.grantType).toBe('client_credentials');
    expect(exchange.assertionType).toBe(JWT_BEARER);
    expectValidClientAssertion(exchange, fake.tokenUrl);

    expect(fake.apiCalls.length).toBeGreaterThanOrEqual(1);
    for (const call of fake.apiCalls) {
      expect(call.authorization).toBe(`Bearer ${fake.accessToken}`);
    }
    expectNoSecrets(first.output, [fake.accessToken, exchange.assertion]);

    const before = fake.exchanges.length;
    const debug = await runCli(['whoami', '--debug']);
    expect(debug.code).toBe(0);
    expect(debug.output).toContain(MACHINE_USER);
    expect(fake.exchanges.length - before).toBe(1);
    expectNoSecrets(debug.output, [
      fake.accessToken,
      fake.exchanges[before].assertion,
    ]);
  });

  it('fails closed with remediation text when the daemon is not running', async () => {
    await stopDaemon();
    expect(fs.existsSync(markerFile(serviceDir))).toBe(true);

    const run = await runCli(['whoami']);
    expect(run.code).not.toBe(0);
    for (const sentinel of REMEDIATION_SENTINELS) {
      expect(run.output).toContain(sentinel);
    }
    expect(fake.exchanges).toHaveLength(0);
    expectNoSecrets(run.output, []);
  });

  it('uses an explicit personal access token with no token exchange, while the daemon is stopped', async () => {
    await stopDaemon();

    const run = await runCli(['whoami'], { SNYK_TOKEN: fake.pat });
    expect(run.code).toBe(0);
    expect(run.output).toContain(PAT_USER);

    expect(fake.exchanges).toHaveLength(0);
    const patCalls = fake.apiCalls.filter(
      (c) => c.authorization === `token ${fake.pat}`,
    );
    expect(patCalls.length).toBeGreaterThanOrEqual(1);
    expectNoSecrets(run.output, [fake.pat]);
  });

  it('returns within a bounded time with remediation text when the daemon hangs', async () => {
    requireDaemon().kill('SIGSTOP');

    const run = await runCli(['whoami']);
    expect(run.elapsedMs).toBeLessThan(6000);
    expect(run.code).not.toBe(0);
    for (const sentinel of REMEDIATION_SENTINELS) {
      expect(run.output).toContain(sentinel);
    }
    expect(fake.exchanges).toHaveLength(0);
    expectNoSecrets(run.output, []);
  });

  it('treats a machine without the marker as unmanaged, with no token exchange', async () => {
    await stopDaemon();
    fs.rmSync(markerFile(serviceDir));

    const run = await runCli(['whoami']);
    expect(run.code).not.toBe(0);
    expect(run.output).toContain('SNYK-0005');
    for (const sentinel of REMEDIATION_SENTINELS) {
      expect(run.output).not.toContain(sentinel);
    }
    expect(fake.exchanges).toHaveLength(0);
    expect(fake.apiCalls.length).toBeGreaterThanOrEqual(1);
    for (const call of fake.apiCalls) {
      expect(call.authorization).toBeUndefined();
    }
    expectNoSecrets(run.output, []);
  });

  it('reports a configuration error when the service directory is relative', async () => {
    const run = await runCli(['whoami'], {
      [SERVICE_DIR_VAR]: 'relative/service-dir',
    });
    expect(run.code).not.toBe(0);
    expect(run.output).toContain(
      'machine credential service directory is not usable',
    );
    expect(run.output).toContain('must be an absolute path');
    expect(fake.exchanges).toHaveLength(0);
    expect(
      fake.apiCalls.filter((c) => c.authorization !== undefined),
    ).toHaveLength(0);
    expectNoSecrets(run.output, []);
  });
});
