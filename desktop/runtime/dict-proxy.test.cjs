'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ALLOWED_FILENAMES, validateDictProxyUrl } = require('./dict-proxy.cjs');

test('dict-proxy allows NAIST-jdic files and CMUdict cmudict.dict over HTTPS', () => {
  assert.equal(ALLOWED_FILENAMES.has('cmudict.dict'), true);
  assert.equal(ALLOWED_FILENAMES.has('manifest.json'), true);

  const cmu = validateDictProxyUrl('https://raw.githubusercontent.com/cmusphinx/cmudict/master/cmudict.dict');
  assert.equal(cmu.ok, true);

  const naist = validateDictProxyUrl('https://github.com/Zydr114/MakoKaraGenerator-App/releases/download/naist-jdic-0.6.3b/base.dat.gz');
  assert.equal(naist.ok, true);

  const loopback = validateDictProxyUrl('http://127.0.0.1:8080/cmudict.dict');
  assert.equal(loopback.ok, true);
});

test('dict-proxy rejects non-whitelisted filenames, non-HTTPS remote URLs, and link-local hosts', () => {
  const badFile = validateDictProxyUrl('https://example.com/secret.txt');
  assert.equal(badFile.ok, false);
  assert.equal(badFile.status, 403);

  const badProto = validateDictProxyUrl('http://example.com/cmudict.dict');
  assert.equal(badProto.ok, false);
  assert.equal(badProto.status, 403);

  const linkLocal = validateDictProxyUrl('https://169.254.169.254/cmudict.dict');
  assert.equal(linkLocal.ok, false);
  assert.equal(linkLocal.status, 403);
});
