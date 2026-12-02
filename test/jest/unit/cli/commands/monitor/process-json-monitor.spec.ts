import { processJsonMonitorResponse } from '../../../../../../src/cli/commands/monitor/process-json-monitor';
import {
  GoodResult,
  BadResult,
} from '../../../../../../src/cli/commands/monitor/types';
import { MonitorError } from '../../../../../../src/lib/errors';

describe('processJsonMonitorResponse', () => {
  it('should include pluginWarnings in JSON output when present', () => {
    const results: GoodResult[] = [
      {
        ok: true,
        data: JSON.stringify({ id: 'test-id', uri: 'test-uri' }),
        path: '/test/path',
        projectName: 'test-project',
        pluginWarnings: [
          'Warning 1: Test warning message',
          'Warning 2: Another test warning',
        ],
      },
    ];

    const jsonOutput = processJsonMonitorResponse(results);
    const parsed = JSON.parse(jsonOutput);

    expect(parsed.pluginWarnings).toBeDefined();
    expect(parsed.pluginWarnings).toEqual([
      'Warning 1: Test warning message',
      'Warning 2: Another test warning',
    ]);
    expect(parsed.projectName).toBe('test-project');
  });

  it('should not include pluginWarnings in JSON output when not present', () => {
    const results: GoodResult[] = [
      {
        ok: true,
        data: JSON.stringify({ id: 'test-id', uri: 'test-uri' }),
        path: '/test/path',
        projectName: 'test-project',
      },
    ];

    const jsonOutput = processJsonMonitorResponse(results);
    const parsed = JSON.parse(jsonOutput);

    expect(parsed.pluginWarnings).toBeUndefined();
    expect(parsed.projectName).toBe('test-project');
  });

  it('should handle multiple results with mixed warnings', () => {
    const results: Array<GoodResult | BadResult> = [
      {
        ok: true,
        data: JSON.stringify({ id: 'test-id-1', uri: 'test-uri-1' }),
        path: '/test/path1',
        projectName: 'test-project-1',
        pluginWarnings: ['Warning from project 1'],
      },
      {
        ok: true,
        data: JSON.stringify({ id: 'test-id-2', uri: 'test-uri-2' }),
        path: '/test/path2',
        projectName: 'test-project-2',
      },
    ];

    const jsonOutput = processJsonMonitorResponse(results);
    const parsed = JSON.parse(jsonOutput);

    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed[0].pluginWarnings).toEqual(['Warning from project 1']);
    expect(parsed[1].pluginWarnings).toBeUndefined();
  });

  it('should not include empty pluginWarnings array', () => {
    const results: GoodResult[] = [
      {
        ok: true,
        data: JSON.stringify({ id: 'test-id', uri: 'test-uri' }),
        path: '/test/path',
        projectName: 'test-project',
        pluginWarnings: [],
      },
    ];

    const jsonOutput = processJsonMonitorResponse(results);
    const parsed = JSON.parse(jsonOutput);

    expect(parsed.pluginWarnings).toBeUndefined();
  });

  it('should handle error results alongside warnings', () => {
    const results: Array<GoodResult | BadResult> = [
      {
        ok: true,
        data: JSON.stringify({ id: 'test-id', uri: 'test-uri' }),
        path: '/test/path',
        pluginWarnings: ['Warning message'],
      },
      {
        ok: false,
        data: new MonitorError(500, 'Test error'),
        path: '/error/path',
      },
    ];

    const jsonOutput = processJsonMonitorResponse(results);
    const parsed = JSON.parse(jsonOutput);

    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed[0].pluginWarnings).toEqual(['Warning message']);
    expect(parsed[1].ok).toBe(false);
  });
});
