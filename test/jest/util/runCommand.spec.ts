import { runCommand } from './runCommand';

const stderrWithRetryWarning = [
  'ordinary line',
  ' WARN    Service temporarily throttled (SNYK-0001)······························',
  '           Automatically retrying in 60 seconds... (attempt 1/3).··············',
  ' Status:  429 Too Many Requests·',
  ' Docs:    https://docs.snyk.io/scan-with-snyk/error-catalog#snyk-0001··········',
].join('\n');

const script = `process.stderr.write(${JSON.stringify(stderrWithRetryWarning)})`;

describe('runCommand', () => {
  it('keeps retry warnings in stderr when keepRetryWarnings is true', async () => {
    const result = await runCommand(process.execPath, ['-e', script], {
      keepRetryWarnings: true,
    });

    expect(result.code).toBe(0);
    expect(result.stderr).toBe(stderrWithRetryWarning);
  });

  it.each([false, undefined])(
    'strips retry warnings from stderr when keepRetryWarnings is %s',
    async (keepRetryWarnings) => {
      const result = await runCommand(process.execPath, ['-e', script], {
        keepRetryWarnings,
      });

      expect(result.code).toBe(0);
      expect(result.stderr.trim()).toBe('ordinary line');
    },
  );
});
