import {
  createIacDir,
  extractBundle,
  makeFileAndDirectoryGenerator,
  createPathExclusionMatcher,
} from '../../../../src/cli/commands/test/iac/local-execution/file-utils';
import * as tar from 'tar';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import { PassThrough } from 'stream';
import { LOCAL_POLICY_ENGINE_DIR } from '../../../../src/cli/commands/test/iac/local-execution/local-cache';
import * as path from 'path';
import { ExcludeFlagInvalidInputError } from '../../../../src/lib/errors/exclude-flag-invalid-input';

describe('extractBundle', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-bundle-'));
    createIacDir();
  });

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(LOCAL_POLICY_ENGINE_DIR, { recursive: true, force: true });
  });

  it('fails to write the file on disk', async () => {
    const mockReadable = new PassThrough();
    const mockError = new Error('A stream error');

    const actualPromise = extractBundle(mockReadable);
    mockReadable.emit('error', mockError);

    await expect(actualPromise).rejects.toThrow(mockError);
  });

  it.each([
    ['a file stream', (file: string) => fs.createReadStream(file)],
    [
      'a piped pass-through stream',
      (file: string) => fs.createReadStream(file).pipe(new PassThrough()),
    ],
  ])('extracts a large gzipped bundle from %s', async (_name, openStream) => {
    const bundleSource = path.join(workDir, 'bundle');
    fs.mkdirSync(bundleSource);
    const wasm = crypto.randomBytes(3 * 1024 * 1024);
    fs.writeFileSync(path.join(bundleSource, 'policy.wasm'), wasm);
    fs.writeFileSync(path.join(bundleSource, 'data.json'), '{"rules":[]}');
    const bundlePath = path.join(workDir, 'bundle.tar.gz');
    await tar.c({ file: bundlePath, gzip: true, cwd: bundleSource }, [
      'policy.wasm',
      'data.json',
    ]);

    await extractBundle(openStream(bundlePath));

    const extractedWasm = fs.readFileSync(
      path.join(LOCAL_POLICY_ENGINE_DIR, 'policy.wasm'),
    );
    expect(extractedWasm.equals(wasm)).toBe(true);
    expect(
      fs.readFileSync(path.join(LOCAL_POLICY_ENGINE_DIR, 'data.json'), 'utf8'),
    ).toEqual('{"rules":[]}');
  });

  it('rejects with the source error when the stream fails midway', async () => {
    const bundleSource = path.join(workDir, 'bundle');
    fs.mkdirSync(bundleSource);
    fs.writeFileSync(
      path.join(bundleSource, 'policy.wasm'),
      Buffer.alloc(8 * 1024 * 1024),
    );
    const bundlePath = path.join(workDir, 'bundle.tar.gz');
    await tar.c({ file: bundlePath, gzip: true, cwd: bundleSource }, [
      'policy.wasm',
    ]);
    const bundle = fs.readFileSync(bundlePath);
    const sourceError = new Error('connection reset');
    const failingStream = new PassThrough();
    const uncaught = jest.fn();
    process.on('uncaughtException', uncaught);

    const extraction = extractBundle(failingStream);
    failingStream.write(bundle.subarray(0, bundle.length / 2));
    failingStream.destroy(sourceError);

    await expect(extraction).rejects.toThrow(sourceError);
    await new Promise((resolve) => setImmediate(resolve));
    process.off('uncaughtException', uncaught);
    expect(uncaught).not.toHaveBeenCalled();
  });

  it('rejects when the bundle is truncated', async () => {
    const bundleSource = path.join(workDir, 'bundle');
    fs.mkdirSync(bundleSource);
    fs.writeFileSync(
      path.join(bundleSource, 'policy.wasm'),
      crypto.randomBytes(1024 * 1024),
    );
    const bundlePath = path.join(workDir, 'bundle.tar.gz');
    await tar.c({ file: bundlePath, gzip: true, cwd: bundleSource }, [
      'policy.wasm',
    ]);
    const truncatedPath = path.join(workDir, 'truncated.tar.gz');
    fs.writeFileSync(
      truncatedPath,
      fs.readFileSync(bundlePath).subarray(0, 100 * 1024),
    );

    await expect(
      extractBundle(fs.createReadStream(truncatedPath)),
    ).rejects.toThrow();
  });
});

describe('makeFileAndDirectoryGenerator', () => {
  const fixturePath = path.join(
    __dirname,
    '../../../fixtures/iac/depth_detection',
  );

  it('iterates over all files in the directory tree, including dotfiles', () => {
    const it = makeFileAndDirectoryGenerator(fixturePath);
    const files = Array.from(it)
      .filter((result) => result.file?.fileName !== undefined)
      .map((result) => result.file?.fileName);

    expect(files).toEqual([
      expect.stringContaining('hidden.tf'),
      expect.stringContaining('.hidden.tf'),
      expect.stringContaining('one.tf'),
      expect.stringContaining('five.tf'),
      expect.stringContaining('six.tf'),
      expect.stringContaining('four.tf'),
      expect.stringContaining('three.tf'),
      expect.stringContaining('two.tf'),
      expect.stringContaining('root.tf'),
    ]);
  });

  it('limits the subdirectory depth when maxDepth option is provided', () => {
    const it = makeFileAndDirectoryGenerator(fixturePath, 3);
    const files = Array.from(it)
      .filter((result) => result.file?.fileName !== undefined)
      .map((result) => result.file?.fileName);

    expect(files).toEqual([
      expect.stringContaining('hidden.tf'),
      expect.stringContaining('.hidden.tf'),
      expect.stringContaining('one.tf'),
      expect.stringContaining('two.tf'),
      expect.stringContaining('root.tf'),
    ]);
  });

  it('throws an error if the path provided is not a directory', () => {
    const it = makeFileAndDirectoryGenerator('missing_path');
    expect(() => Array.from(it)).toThrowError();
  });

  it('prunes the directory tree when an exclusion matcher is provided', () => {
    const isExcluded = createPathExclusionMatcher('one');

    const it = makeFileAndDirectoryGenerator(
      fixturePath,
      undefined,
      isExcluded,
    );
    const results = Array.from(it);

    const files = results
      .filter((r) => r.file?.fileName !== undefined)
      .map((r) => r.file?.fileName);

    const directories = results
      .filter((r) => r.directory !== undefined)
      .map((r) => r.directory);

    expect(files).not.toContainEqual(expect.stringContaining('five.tf'));
    expect(files).not.toContainEqual(expect.stringContaining('six.tf'));
    expect(files).not.toContainEqual(expect.stringContaining('one.tf'));

    expect(directories).not.toContainEqual(expect.stringContaining('/one'));

    expect(files).toContainEqual(expect.stringContaining('root.tf'));
    expect(files).toContainEqual(expect.stringContaining('hidden.tf'));
  });

  it('does not exclude the root path if it happens to match the exclude name partially', () => {
    const isExcluded = createPathExclusionMatcher('depth');
    const it = makeFileAndDirectoryGenerator(
      fixturePath,
      undefined,
      isExcluded,
    );

    const results = Array.from(it);

    expect(results.length).toBeGreaterThan(0);
    // The first yielded item should be the root fixture path itself.
    expect(results[0].directory).toBe(fixturePath);

    const hasRootTf = results.some((r) => r.file?.fileName.endsWith('root.tf'));
    expect(hasRootTf).toBe(true);
  });
});

describe('createPathExclusionMatcher', () => {
  it('returns a matcher that returns false for everything when input is undefined or empty', () => {
    const isExcludedUndefined = createPathExclusionMatcher(undefined as any);
    expect(isExcludedUndefined('any/path/file.tf')).toBe(false);

    const isExcludedEmpty = createPathExclusionMatcher('');
    expect(isExcludedEmpty('any/path/file.tf')).toBe(false);

    const isExcludedSpace = createPathExclusionMatcher('   ');
    expect(isExcludedSpace('any/path/file.tf')).toBe(false);
  });

  it('handles spaces between comma-separated values', () => {
    const isExcluded = createPathExclusionMatcher(' node_modules ,  temp ');
    expect(isExcluded('node_modules')).toBe(true);
    expect(isExcluded('temp')).toBe(true);
  });

  it('matches files/directories by basename at any depth', () => {
    const isExcluded = createPathExclusionMatcher('node_modules,temp');

    expect(isExcluded('node_modules')).toBe(true);
    expect(isExcluded('src/project/node_modules')).toBe(true);
    expect(isExcluded('src/project/node_modules/axios/index.js')).toBe(true);
    expect(isExcluded('src/temp')).toBe(true);

    expect(isExcluded('src/index.tf')).toBe(false);
    expect(isExcluded('node_modules_suffix')).toBe(false);
  });

  it('throws ExcludeFlagInvalidInputError if a path separator is provided', () => {
    expect(() => createPathExclusionMatcher('src/utils')).toThrow(
      ExcludeFlagInvalidInputError,
    );
    expect(() => createPathExclusionMatcher('subfolder\\path')).toThrow(
      ExcludeFlagInvalidInputError,
    );
  });
});
