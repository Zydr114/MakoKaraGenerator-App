import { describe, expect, it } from 'vitest';
import { BackendError } from '../../src/client';
import type { EffectPackageInspectResponse } from '../../src/protocol';
import { classifyTemplatePackage, inspectPackageBatch } from '../../src/editor/library/batch-mkfx-import';
import { referenceKey } from '../../src/editor/model/full-template';

function pkg(packageId: string, packageRevision = 'r1', structureValid = true): EffectPackageInspectResponse {
  return {
    packageId,
    packageRevision,
    reference: { kind: 'asset', packageId, packageRevision, packageAssetId: packageId },
    name: packageId,
    version: '1.0.0',
    structureValid,
    manifest: {},
    manifestJson: '{}',
    parameters: [],
    exports: [],
    bindingKinds: [],
    inputs: [],
    files: [],
    diagnostics: structureValid ? [] : [{ code: 'InvalidManifest', path: 'manifest.json', message: 'Missing export' }],
    protocolVersion: '1',
  };
}

const files = (...names: string[]) => names.map((name) => new File([], `${name}.mkfx`));

describe('batch .mkfx import', () => {
  it('keeps inspecting after a read failure and an invalid package, with at most two checks in flight', async () => {
    const progress: number[] = [];
    const failed = new Error('Unreadable archive');
    const invalid = pkg('invalid', 'r1', false);
    let active = 0;
    let peak = 0;
    const results = await inspectPackageBatch(files('first', 'broken', 'invalid', 'later', 'last'), async (file) => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (file.name === 'broken.mkfx') throw failed;
      if (file.name === 'invalid.mkfx') return invalid;
      return pkg(file.name);
    }, (done) => progress.push(done));

    expect(peak).toBe(2);
    expect(progress).toEqual([1, 2, 3, 4, 5]);
    expect(results).toEqual([
      { status: 'inspected', fileName: 'first.mkfx', pkg: pkg('first.mkfx') },
      { status: 'failed', fileName: 'broken.mkfx', error: failed },
      { status: 'inspected', fileName: 'invalid.mkfx', pkg: invalid },
      { status: 'inspected', fileName: 'later.mkfx', pkg: pkg('later.mkfx') },
      { status: 'inspected', fileName: 'last.mkfx', pkg: pkg('last.mkfx') },
    ]);
  });

  it('keeps the first copy of each package ID and revision pair', async () => {
    const first = pkg('effect');
    const next = pkg('effect', 'r2');
    const other = pkg('another');
    const byName = new Map([
      ['effect.mkfx', first],
      ['copy.mkfx', first],
      ['new-version.mkfx', next],
      ['another.mkfx', other],
    ]);
    const results = await inspectPackageBatch(files('effect', 'copy', 'new-version', 'another'), async (file) => byName.get(file.name)!, () => {});

    expect(results.map((result) => result.fileName)).toEqual(['effect.mkfx', 'new-version.mkfx', 'another.mkfx']);
  });

  it('stops starting inspections and reporting progress when the batch is canceled', async () => {
    const inspected: string[] = [];
    const progress: number[] = [];
    let current = true;
    const batch = inspectPackageBatch(files('one', 'two', 'three', 'four'), async (file) => {
      inspected.push(file.name);
      return pkg(file.name);
    }, (done) => progress.push(done), () => current);
    current = false;
    await batch;

    expect(inspected).toEqual(['one.mkfx', 'two.mkfx']);
    expect(progress).toEqual([]);
  });

  it('retries transient requestQuotaExceeded errors before succeeding', async () => {
    let attempts = 0;
    const delays: number[] = [];
    const results = await inspectPackageBatch(
      files('busy'),
      async () => {
        attempts++;
        if (attempts < 3) {
          throw new BackendError(429, { code: 'requestQuotaExceeded', message: '上传准备并发已达到上限。', protocolVersion: '1' });
        }
        return pkg('busy');
      },
      () => {},
      () => true,
      async (ms) => {
        delays.push(ms);
      },
    );

    expect(attempts).toBe(3);
    expect(delays).toEqual([120, 240]);
    expect(results).toEqual([{ status: 'inspected', fileName: 'busy.mkfx', pkg: pkg('busy') }]);
  });

  it('classifies existing, replacing, new, and invalid packages for the template', () => {
    const existing = pkg('effect');
    const unused = pkg('unused');
    const references = [existing.reference, unused.reference];
    const used = new Set([referenceKey(existing.reference)]);
    const classify = (inspected: EffectPackageInspectResponse) =>
      classifyTemplatePackage({ status: 'inspected', fileName: 'effect.mkfx', pkg: inspected }, references, used);

    expect(classify(existing)).toBe('present');
    expect(classify(pkg('effect', 'r2'))).toBe('replace');
    expect(classify(pkg('new'))).toBe('add');
    expect(classify(pkg('unused', 'r2'))).toBe('add');
    expect(classify(pkg('effect', 'r1', false))).toBe('invalid');
    expect(classifyTemplatePackage({ status: 'failed', fileName: 'broken.mkfx', error: new Error('Unreadable archive') }, references, used)).toBe('invalid');
  });
});
