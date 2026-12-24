import { fakeServer, getFirstIPv4Address } from '../../acceptance/fake-server';
import { runSnykCLI } from '../util/runSnykCLI';
import { getAvailableServerPort } from '../util/getServerPort';
import { Snyk } from '@snyk/error-catalog-nodejs-public';
import { EXIT_CODES } from '../../../src/cli/exit-codes';
import { getCliConfig, restoreCliConfig } from '../../acceptance/config-helper';

jest.setTimeout(1000 * 60);

const TIMEOUT_SECS = 5;
const GRACE_PERIOD_SECS = 5;
const SERVER_DELAY_MS = 10000;
const FAKE_ORG = '11111111-1111-1111-1111-111111111111';

/**
 * X-RateLimit-Reset: seconds remaining until the rate limit resets (int as string on the wire).
 * Used with the go-application-framework retry middleware in throttle scenarios.
 */
const RATE_LIMIT_SECONDS_REMAINING = 2;

const UNREACHABLE_PROXY = 'http://127.0.0.1:1';

// Commands that should behave consistently across all fault scenarios
const COMMANDS_UNDER_TEST = [
  'test',
  'code test',
  'container test scratch',
  'container monitor scratch',
  'iac test',
  'secrets test',
  'monitor',
  'whoami',
  'auth 11111111-2222-3333-4444-555555555555',
  'sbom --org=11111111-1111-1111-1111-111111111111 --format=cyclonedx1.4+json',
  'container sbom scratch --format=cyclonedx1.4+json',
  'sbom test --experimental --file=package.json',
  'aibom test --experimental',
];

interface ScenarioContext {
  server: ReturnType<typeof fakeServer>;
  savedConfig?: Record<string, string>;
}

interface TestResult {
  code: number;
  stdout: string;
  stderr: string;
  command: string;
  duration: number;
}

interface AssertionContext {
  server: ReturnType<typeof fakeServer>;
  result: TestResult;
}

interface ResilienceScenario {
  name: string;
  description: string;
  setup: (ctx: ScenarioContext) => void | Promise<void>;
  teardown?: (ctx: ScenarioContext) => void | Promise<void>;
  expectedExitCode: number;
  expectedErrorCode?: string;
  assert?: (ctx: AssertionContext) => void; // Additional scenario-specific assertions
  envOverrides?: Record<string, string>;
  bufferOutput?: boolean;
  skip?: string[]; // Commands to skip for this scenario (not yet consistent)
  onlyCommands?: string[];
}

const RESILIENCE_SCENARIOS: ResilienceScenario[] = [
  // Scenario 1
  {
    name: 'maintenance-window',
    description: 'Backend in maintenance mode (503 with error catalog)',
    setup: ({ server }) => {
      const maintenanceErrorRes = {
        jsonapi: { version: '1.0' },
        errors: [new Snyk.MaintenanceWindowError('').toJsonApiErrorObject()],
        description: 'Maintenance window',
      };
      server.setGlobalResponse(
        maintenanceErrorRes,
        parseInt(maintenanceErrorRes.errors[0].status),
      );
    },
    expectedExitCode: EXIT_CODES.EX_TEMPFAIL,
    expectedErrorCode: 'SNYK-0099',
    assert: ({ server }) => {
      // Verify no retries (fail fast for maintenance)
      // Each snyk-request-id should appear only once - duplicates indicate retries
      const requests = server.getRequests();
      const requestIdCounts = new Map<string, number>();
      for (const req of requests) {
        const header = req.headers?.['snyk-request-id'];
        const requestId = Array.isArray(header) ? header[0] : header;
        if (requestId) {
          requestIdCounts.set(
            requestId,
            (requestIdCounts.get(requestId) ?? 0) + 1,
          );
        }
      }
      for (const count of requestIdCounts.values()) {
        expect(count).toBe(1);
      }
    },
    envOverrides: {
      // Enable retries to verify they are NOT used
      SNYK_MAX_ATTEMPTS: '10',
    },
  },

  // Scenario 2
  {
    name: 'timeout',
    description: 'CLI times out before command finishes',
    setup: ({ server }) => {
      server.setResponseDelay(SERVER_DELAY_MS);
    },
    expectedExitCode: EXIT_CODES.EX_UNAVAILABLE,
    expectedErrorCode: 'SNYK-CLI-0026',
    assert: ({ result, server }) => {
      // Verify timeout occurred within expected bounds
      expect(result.duration).toBeGreaterThanOrEqual(TIMEOUT_SECS * 1000);
      expect(result.duration).toBeLessThan(
        (TIMEOUT_SECS + GRACE_PERIOD_SECS) * 1000,
      );

      const requests = server.getRequests();
      const instrumentationRequest = requests.find((r) =>
        r.url?.includes(`/api/hidden/orgs/${FAKE_ORG}/analytics`),
      );
      //eslint-disable-next-line jest/no-standalone-expect
      expect(instrumentationRequest).toBeDefined();
    },
    envOverrides: {
      SNYK_TIMEOUT_SECS: String(TIMEOUT_SECS),
    },
    skip: ['container sbom scratch'],
  },

  // Scenario 3
  {
    name: 'unauthorized-401',
    description: 'Backend returns 401 Unauthorized',
    setup: ({ server }) => {
      server.setGlobalResponse(
        {
          jsonapi: { version: '1.0' },
          errors: [new Snyk.UnauthorisedError('').toJsonApiErrorObject()],
        },
        401,
      );
    },
    expectedExitCode: EXIT_CODES.ERROR,
    expectedErrorCode: 'SNYK-0005',
    skip: [
      'container sbom scratch',
      'container test scratch',
      'container monitor scratch',
      'iac test',
      'secrets test',
      'auth', // auth doesn't need to
    ],
  },

  // Scenario 4
  {
    name: 'mid-execution-maintenance',
    description: 'Backend enters maintenance after initial successful requests',
    setup: ({ server }) => {
      const maintenanceErrorRes = {
        jsonapi: { version: '1.0' },
        errors: [new Snyk.MaintenanceWindowError('').toJsonApiErrorObject()],
        description: 'Maintenance window',
      };

      // First request succeeds, subsequent requests hit maintenance
      server.setNextStatusCode(200);
      server.setNextStatusCode(200);
      server.setNextStatusCode(200);
      server.setNextStatusCode(200);
      server.setGlobalResponse(
        maintenanceErrorRes,
        parseInt(maintenanceErrorRes.errors[0].status),
      );
    },
    expectedExitCode: EXIT_CODES.EX_TEMPFAIL,
    expectedErrorCode: 'SNYK-0099',
    skip: [
      'whoami', // Single-request commands won't hit the failure
      'auth', // Single-request commands won't hit the failure
      'container monitor scratch',
    ],
  },

  // Scenario 5
  {
    name: 'rate-limit-reset-retry-recovery',
    description:
      '429 with X-RateLimit-Reset (seconds remaining): shows retry warning, backs off, then succeeds',
    setup: ({ server }) => {
      const throttleBody = {
        jsonapi: { version: '1.0' },
        errors: [new Snyk.TooManyRequestsError('').toJsonApiErrorObject()],
      };

      const okSelf = {
        jsonapi: { version: '1.0' },
        data: {
          type: 'user',
          id: '11111111-2222-3333-4444-555555555555',
          attributes: {
            name: 'John Doe',
            default_org_context: '55555555-5555-5555-5555-555555555555',
            username: 'john.doe@snyk.io',
            email: 'john.doe@snyk.io',
            avatar_url: 'https://s.gravatar.com/avatar/snykdog.png',
          },
        },
        links: { self: '/self?version=2024-10-15' },
      };

      const selfPaths = ['/api/rest/self', '/rest/self'];
      for (const path of selfPaths) {
        // whoami --json calls /rest/self twice (GetUserMe + GetSelf).
        server.setEndpointResponses(path, [
          throttleBody,
          throttleBody,
          okSelf,
          okSelf,
        ]);
        server.setEndpointStatusCodes(path, [429, 429, 200, 200]);
        server.setEndpointHeaders(path, {
          'X-RateLimit-Reset': String(RATE_LIMIT_SECONDS_REMAINING),
        });
      }
    },
    expectedExitCode: 0,
    envOverrides: {
      SNYK_MAX_ATTEMPTS: '10',
    },
    // Bypass runCommand's stripRetryWarnings on stderr so the test can assert on SNYK-0001.
    bufferOutput: true,
    onlyCommands: ['whoami --experimental', 'whoami --experimental --json'],
    assert: ({ server, result }) => {
      const selfHits = server
        .getRequests()
        .filter((r) => (r.url ?? '').includes('/rest/self'));
      // eslint-disable-next-line jest/no-standalone-expect
      expect(selfHits.length).toBeGreaterThanOrEqual(3);

      // Retry warnings use the catalog error code (stable); avoid asserting on prose.
      // eslint-disable-next-line jest/no-standalone-expect
      expect(result.stderr).toContain('SNYK-0001');
      const rateLimitWarnings = result.stderr.match(/SNYK-0001/g);
      // eslint-disable-next-line jest/no-standalone-expect
      expect(rateLimitWarnings).toHaveLength(2);
      // eslint-disable-next-line jest/no-standalone-expect
      expect(result.stdout).not.toContain('SNYK-0001');

      if (result.command.includes('--json')) {
        // eslint-disable-next-line jest/no-standalone-expect
        expect(JSON.parse(result.stdout)).toEqual({
          id: '11111111-2222-3333-4444-555555555555',
          username: 'john.doe@snyk.io',
          email: 'john.doe@snyk.io',
          name: 'John Doe',
        });
      } else {
        // eslint-disable-next-line jest/no-standalone-expect
        expect(result.stdout.trim()).toBe('john.doe@snyk.io');
      }
    },
  },

  // Scenario 6
  {
    name: 'unreachable-proxy',
    description: 'Proxy is configured but refuses the connection',
    setup: () => {
      // No server side setup, the request never leaves the machine.
    },
    expectedExitCode: EXIT_CODES.ERROR,
    expectedErrorCode: 'SNYK-CLI-0028',
    onlyCommands: ['whoami --experimental'],
    envOverrides: {
      HTTP_PROXY: UNREACHABLE_PROXY,
      HTTPS_PROXY: UNREACHABLE_PROXY,
      http_proxy: UNREACHABLE_PROXY,
      https_proxy: UNREACHABLE_PROXY,
      NO_PROXY: '',
      no_proxy: '',
    },
    assert: ({ server, result }) => {
      expect(server.getRequests()).toHaveLength(0);
      expect(result.stdout).toContain(UNREACHABLE_PROXY);
    },
  },
];

function shouldSkip(scenario: ResilienceScenario, command: string): boolean {
  if (!scenario.skip) return false;
  return scenario.skip.some((skip) => command.startsWith(skip));
}

describe('Resilience - Consistent CLI Behavior', () => {
  let server: ReturnType<typeof fakeServer>;
  let baseEnv: Record<string, string>;

  beforeAll(async () => {
    const ipAddr = getFirstIPv4Address();
    const port = await getAvailableServerPort(process);
    const baseApi = '/api/v1';

    baseEnv = {
      ...process.env,
      SNYK_API: 'http://' + ipAddr + ':' + port + baseApi,
      SNYK_HOST: 'http://' + ipAddr + ':' + port,
      SNYK_TOKEN: '123456789',
      SNYK_HTTP_PROTOCOL_UPGRADE: '0',
      SNYK_CFG_ORG: FAKE_ORG,
      // Reading this flag triggers a network call earlier than the tests
      // expect, which breaks due to the slow network calls mechanism these
      // tests use to trigger timeouts.
      INTERNAL_SNYK_CONTRIBUTORS_ENABLED: 'false',
    };

    server = fakeServer(baseApi, baseEnv.SNYK_TOKEN);
    await server.listenPromise(port);
  });

  beforeEach(() => {
    server.setOrgSetting('secrets', true);
  });

  afterEach(() => {
    server.restore();
  });

  afterAll(async () => {
    await server.closePromise();
  });

  describe.each(RESILIENCE_SCENARIOS)(
    '$name: $description',
    (scenario: ResilienceScenario) => {
      const commandPool =
        scenario.onlyCommands && scenario.onlyCommands.length > 0
          ? scenario.onlyCommands
          : COMMANDS_UNDER_TEST;

      const commandsToRun = commandPool.filter(
        (cmd) => !shouldSkip(scenario, cmd),
      );
      const commandsToSkip = commandPool.filter((cmd) =>
        shouldSkip(scenario, cmd),
      );

      if (commandsToSkip.length > 0) {
        it.skip.each(commandsToSkip)('"%s" (not yet consistent)', () => {});
      }

      it.each(commandsToRun)('"%s"', async (command) => {
        const ctx: ScenarioContext = { server };
        const requiresConfigRestore = command.startsWith('auth');

        try {
          if (requiresConfigRestore) {
            ctx.savedConfig = await getCliConfig();
          }

          await scenario.setup(ctx);
          const env = { ...baseEnv, ...scenario.envOverrides };

          const startTime = Date.now();
          const cliResult = await runSnykCLI(command, {
            env,
            bufferOutput: scenario.bufferOutput,
          });
          const duration = Date.now() - startTime;
          const { code } = cliResult;
          const stdout = scenario.bufferOutput
            ? (cliResult.stdoutBuffer?.toString('utf-8') ?? '')
            : cliResult.stdout;
          const stderr = scenario.bufferOutput
            ? (cliResult.stderrBuffer?.toString('utf-8') ?? '')
            : cliResult.stderr;

          // Common assertions
          expect(code).toEqual(scenario.expectedExitCode);
          if (scenario.expectedErrorCode !== undefined) {
            expect(stdout).toContain(scenario.expectedErrorCode);
          }

          // Scenario-specific assertions
          if (scenario.assert) {
            scenario.assert({
              server,
              result: { code, stdout, stderr, command, duration },
            });
          }
        } finally {
          server.restore();
          if (scenario.teardown) {
            await scenario.teardown(ctx);
          }
          if (requiresConfigRestore && ctx.savedConfig) {
            await restoreCliConfig(ctx.savedConfig);
          }
        }
      });
    },
  );
});
