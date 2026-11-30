import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { imagingReadTask, validateImagingRead } from './imaging-ai';
import { imageSources, loadImage, resolveSource } from './imaging-images';

const good = { findings: ['Lung fields are clear.'], impression: 'No acute abnormality seen.', confidence: 84.6, limitations: [], imageQuality: 'Good' };
const ORIGINS = ['http://localhost:5173'];

describe('imaging AI read', () => {
  test('accepts a valid read and rounds the confidence', () => {
    assert.equal(validateImagingRead(good)?.confidence, 85);
  });

  test('rejects missing parts, bad quality and identifiers', () => {
    assert.equal(validateImagingRead({ ...good, findings: [] }), null);
    assert.equal(validateImagingRead({ ...good, imageQuality: 'Great' }), null);
    assert.equal(validateImagingRead({ ...good, impression: 'Patient MHK202694604 is fine' }), null);
  });

  test('the task carries the images and is plainly a sample offline', () => {
    const t = imagingReadTask({ title: 'Chest X-Ray', modality: 'X-Ray', bodyPart: 'Chest', imageCount: 1 }, [{ mediaType: 'image/jpeg', data: 'AA==' }]);
    assert.equal(t.images?.length, 1);
    assert.equal(t.sample().confidence, 0);
    assert.ok(t.validate(t.sample()));
  });
});

describe('imaging images', () => {
  test('sources: slices first, no repeats, at most 4', () => {
    assert.deepEqual(imageSources({ slices: ['/a.jpg', '/b.jpg'], thumbnailUrl: '/a.jpg' }), ['/a.jpg', '/b.jpg']);
    assert.equal(imageSources({ slices: ['1', '2', '3', '4', '5'] }).length, 4);
  });

  test('only the web app origin is fetched', () => {
    assert.equal(resolveSource('/demo/x.jpg', ORIGINS), 'http://localhost:5173/demo/x.jpg');
    assert.equal(resolveSource('http://169.254.169.254/latest', ORIGINS), null);
    assert.equal(resolveSource('file:///etc/passwd', ORIGINS), null);
    assert.ok(resolveSource('https://upload.wikimedia.org/wikipedia/commons/a.jpg', ORIGINS));
  });

  test('loads a data URL and a fetched image', async () => {
    assert.deepEqual(await loadImage('data:image/png;base64,AAAA', ORIGINS), { mediaType: 'image/png', data: 'AAAA' });
    const fetcher = async () => ({ ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => new Uint8Array([1, 2]).buffer });
    assert.deepEqual(await loadImage('/demo/x.jpg', ORIGINS, fetcher), { mediaType: 'image/jpeg', data: 'AQI=' });
    const html = async () => ({ ok: true, status: 200, headers: { get: () => 'text/html' }, arrayBuffer: async () => new ArrayBuffer(1) });
    await assert.rejects(loadImage('/missing.jpg', ORIGINS, html), /not an image/);
  });
});
