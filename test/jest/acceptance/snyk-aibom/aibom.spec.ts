import { runSnykCLI } from '../../util/runSnykCLI';
import { Request } from 'express';
import {
  fakeServer,
  getFirstIPv4Address,
} from '../../../acceptance/fake-server';
import { getServerPort } from '../../util/getServerPort';
import { resolve } from 'path';
import * as os from 'os';

jest.setTimeout(1000 * 60 * 5);

function aiBomRestEndpointRequests(requests: Request[]): string[] {
  const res: string[] = [];
  for (const request of requests) {
    if (request.url.includes('/ai_boms/upload')) {
      res.push(`${request.method}:/ai_boms/upload`);
    } else if (request.url.includes('cli_policy_test')) {
      res.push(`${request.method}:/ai_boms/cli_policy_test`);
    } else if (request.url.includes('/ai_boms')) {
      res.push(`${request.method}:/ai_boms`);
    } else if (request.url.includes('/ai_bom_jobs')) {
      res.push(`${request.method}:/ai_bom_jobs`);
    } else if (request.url.match(/.*\/upload_revisions\/.*\/files/)) {
      res.push(`${request.method}:/upload_revisions/:uploadRevisionId/files`);
    } else if (request.url.match(/.*\/upload_revisions\/.*/)) {
      res.push(`${request.method}:/upload_revisions/:uploadRevisionId`);
    } else if (request.url.match(/.*\/upload_revisions/)) {
      res.push(`${request.method}:/upload_revisions`);
    }
  }
  return res;
}

function getCreateAIBOMRequests(requests: Request[]): Request[] {
  return requests.filter(
    (request) =>
      request.method === 'POST' &&
      request.url.includes('/ai_boms') &&
      !request.url.includes('/ai_boms/upload') &&
      !request.url.includes('cli_policy_test'),
  );
}

describe('snyk aibom (mocked servers only)', () => {
  let server: ReturnType<typeof fakeServer>;
  let envWithoutAuth: Record<string, string>;
  let env: Record<string, string>;
  const port = getServerPort(process);
  const baseApi = '/api/v1';
  const ipAddress = getFirstIPv4Address();
  const initialEnvVarsWithoutAuth = {
    ...process.env,
    SNYK_API: `http://${ipAddress}:${port}${baseApi}`,
    SNYK_HOST: `http://${ipAddress}:${port}`,
    TEST_SNYK_TOKEN: 'UNSET',
    SNYK_HTTP_PROTOCOL_UPGRADE: '0',
  };
  const initialEnvVars = {
    ...process.env,
    SNYK_API: `http://${ipAddress}:${port}${baseApi}`,
    SNYK_HOST: `http://${ipAddress}:${port}`,
    SNYK_TOKEN: '123456789',
    SNYK_CFG_ORG: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    SNYK_HTTP_PROTOCOL_UPGRADE: '0',
  };

  const projectRoot = resolve(__dirname, '../../../..');
  const pythonChatbotProject = resolve(
    projectRoot,
    'test/fixtures/ai-bom/python-chatbot',
  );

  const excludedProject = resolve(
    projectRoot,
    'test/fixtures/ai-bom/not-supported',
  );

  beforeAll(() => {
    return new Promise<void>((resolve, reject) => {
      try {
        let serversReady = 0;
        const totalServers = 1;
        const checkAndResolve = () => {
          serversReady++;
          if (serversReady === totalServers) {
            resolve();
          }
        };

        server = fakeServer(baseApi, 'snykToken');
        server.listen(port, checkAndResolve);
      } catch (error) {
        reject(error);
      }
    });
  });

  afterAll(() => {
    return new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });

  beforeEach(() => {
    jest.resetAllMocks();
    server.restore();
    env = {
      ...initialEnvVars,
    };
    envWithoutAuth = {
      ...initialEnvVarsWithoutAuth,
    };
  });

  test('`aibom` generates an AI-BOM CycloneDX with components', async () => {
    expect(server.getRequests().length).toEqual(0);
    const { code, stdout } = await runSnykCLI(
      `aibom ${pythonChatbotProject} --experimental`,
      {
        env,
      },
    );
    let bom: any;
    expect(code).toEqual(0);
    expect(() => {
      bom = JSON.parse(stdout);
    }).not.toThrow();

    const aiBomRequests = aiBomRestEndpointRequests(server.getRequests());
    expect(aiBomRequests).toEqual([
      'POST:/ai_boms',
      'POST:/upload_revisions',
      'POST:/upload_revisions/:uploadRevisionId/files',
      'PATCH:/upload_revisions/:uploadRevisionId',
      'POST:/ai_boms',
      'GET:/ai_bom_jobs',
      'GET:/ai_boms',
    ]);

    expect(bom).toMatchObject({
      $schema: 'https://cyclonedx.org/schema/bom-1.6.schema.json',
      specVersion: '1.6',
      bomFormat: 'CycloneDX',
    });
    expect(bom.components.length).toBeGreaterThan(1);
  });

  test('`aibom` passes enriched=true when --enriched flag is set', async () => {
    expect(server.getRequests().length).toEqual(0);
    const { code } = await runSnykCLI(
      `aibom ${pythonChatbotProject} --experimental --enriched`,
      {
        env,
      },
    );
    expect(code).toEqual(0);

    const createRequests = getCreateAIBOMRequests(server.getRequests());
    expect(createRequests.length).toBeGreaterThanOrEqual(2);
    expect(createRequests[1].url).toContain('enriched=true');
  });

  test('`aibom` uses upload endpoint if --upload flag is set', async () => {
    expect(server.getRequests().length).toEqual(0);
    const { code, stdout } = await runSnykCLI(
      `aibom ${pythonChatbotProject} --experimental --upload --repo "python-chatbot"`,
      {
        env,
      },
    );
    let bom: any;
    expect(code).toEqual(0);
    expect(() => {
      bom = JSON.parse(stdout);
    }).not.toThrow();

    const aiBomRequests = aiBomRestEndpointRequests(server.getRequests());
    expect(aiBomRequests).toEqual([
      'POST:/ai_boms',
      'POST:/upload_revisions',
      'POST:/upload_revisions/:uploadRevisionId/files',
      'PATCH:/upload_revisions/:uploadRevisionId',
      'POST:/ai_boms/upload',
      'GET:/ai_bom_jobs',
      'GET:/ai_boms',
    ]);

    expect(bom).toMatchObject({
      $schema: 'https://cyclonedx.org/schema/bom-1.6.schema.json',
      specVersion: '1.6',
      bomFormat: 'CycloneDX',
    });
    expect(bom.components.length).toBeGreaterThan(1);
  });

  test('`aibom` fails if api is unavailable', async () => {
    expect(server.getRequests().length).toEqual(0);
    server.setStatusCode(404);
    const { code, stdout } = await runSnykCLI(
      `aibom ${pythonChatbotProject} --experimental`,
      {
        env,
      },
    );
    expect(code).toEqual(2);

    const aiBomRequests = aiBomRestEndpointRequests(server.getRequests());
    expect(aiBomRequests).toEqual(['POST:/ai_boms']);

    expect(stdout).toContain('unexpected status code 404 for CreateAIBOM');
  });

  test('`aibom` generates an AI-BOM CycloneDX in the HTML format', async () => {
    const { code, stdout } = await runSnykCLI(
      `aibom ${pythonChatbotProject} --experimental --html`,
      {
        env,
      },
    );
    expect(code).toEqual(0);
    expect(stdout).toContain('<!DOCTYPE html>');
    expect(stdout).toContain(
      'https://cyclonedx.org/schema/bom-1.6.schema.json',
    );
  });

  describe('aibom error handling', () => {
    test('handles unauthenticated', async () => {
      expect(server.getRequests().length).toEqual(0);
      server.setStatusCode(401);
      const { code, stdout } = await runSnykCLI(
        `aibom ${pythonChatbotProject} --experimental`,
        {
          env,
        },
      );
      const aiBomRequests = aiBomRestEndpointRequests(server.getRequests());
      expect(aiBomRequests).toEqual(['POST:/ai_boms']);
      expect(code).toEqual(2);
      expect(stdout).toContain('Authentication error (SNYK-0005)');
    });

    test('handles org has no access', async () => {
      expect(server.getRequests().length).toEqual(0);
      server.setStatusCode(403);
      const { code, stdout } = await runSnykCLI(
        `aibom ${pythonChatbotProject} --experimental`,
        {
          env,
        },
      );
      const aiBomRequests = aiBomRestEndpointRequests(server.getRequests());
      expect(aiBomRequests).toEqual(['POST:/ai_boms']);
      expect(code).toEqual(2);
      expect(stdout).toContain('Forbidden (SNYK-AIBOM-0002)');
    });

    test('handles rate limiting', async () => {
      expect(server.getRequests().length).toEqual(0);
      server.setStatusCode(429);
      const { code, stdout } = await runSnykCLI(
        `aibom ${pythonChatbotProject}`,
        {
          env,
        },
      );
      const aiBomRequests = aiBomRestEndpointRequests(server.getRequests());
      expect(aiBomRequests).toEqual(['POST:/ai_boms']);
      expect(code).toEqual(2);
      expect(stdout).toContain('Service temporarily throttled (SNYK-0001)');
    });

    test('handles a project with all files excluded', async () => {
      const { code, stdout } = await runSnykCLI(
        `aibom ${excludedProject} --experimental`,
        {
          env,
        },
      );
      expect(code).toEqual(3);
      expect(stdout).toContain('No supported files (SNYK-AIBOM-0003)');
    });

    test('handles no SNYK_TOKEN', async () => {
      const { code, stdout } = await runSnykCLI(
        `aibom ${pythonChatbotProject} --experimental`,
        {
          env: envWithoutAuth,
        },
      );
      expect(code).toEqual(2);
      expect(stdout).toContain('Authentication error (SNYK-0005)');
    });
  });

  describe('snyk aibom test', () => {
    test('`aibom test` runs policy test and returns open issues (exit code 1)', async () => {
      expect(server.getRequests().length).toEqual(0);
      const { code, stdout } = await runSnykCLI(
        `aibom test ${pythonChatbotProject} --experimental`,
        {
          env,
        },
      );
      expect(code).toEqual(1);

      const aiBomRequests = aiBomRestEndpointRequests(server.getRequests());
      expect(aiBomRequests).toContain('POST:/ai_boms/cli_policy_test');
      expect(aiBomRequests).toEqual([
        'POST:/ai_boms',
        'POST:/upload_revisions',
        'POST:/upload_revisions/:uploadRevisionId/files',
        'PATCH:/upload_revisions/:uploadRevisionId',
        'POST:/ai_boms',
        'GET:/ai_bom_jobs',
        'GET:/ai_boms',
        'POST:/ai_boms/cli_policy_test',
      ]);

      expect(stdout).toContain('AI BOM policy test');
      expect(stdout).toContain('Test summary');
      expect(stdout).toContain('Disallowed model');
      expect(stdout).toContain('Open');
    });

    test('`aibom test` fails if api is unavailable', async () => {
      expect(server.getRequests().length).toEqual(0);
      server.setStatusCode(404);
      const { code } = await runSnykCLI(
        `aibom test ${pythonChatbotProject} --experimental`,
        {
          env,
        },
      );
      expect(code).toEqual(2);
    });

    test('`aibom test` with --json-file-output writes results to file', async () => {
      const outputPath = resolve(
        os.tmpdir(),
        `aibom-test-output-${Date.now()}.json`,
      );
      const { code } = await runSnykCLI(
        `aibom test ${pythonChatbotProject} --experimental --json-file-output=${outputPath}`,
        {
          env,
        },
      );
      expect(code).toEqual(1);
      const fs = await import('fs');
      const content = fs.readFileSync(outputPath, 'utf8');
      const result = JSON.parse(content);
      expect(result.data).toBeDefined();
      expect(result.data.attributes.issues).toHaveLength(1);
      expect(result.data.attributes.issues[0].description).toEqual(
        'Disallowed model',
      );
      fs.unlinkSync(outputPath);
    });
  });
});
