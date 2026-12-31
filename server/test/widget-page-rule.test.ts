import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.js';
import { WIDGET_PAGE_RULE } from '../src/widget-page-rule.js';

/**
 * With widgets off, nothing the server sends may change: the page is byte for
 * byte the file on disk, with the headers it always had. With them on, only
 * pages change, and header and mark always come together.
 */
const PAGE = `<!doctype html>\n<html lang="en">\n\t<head>\n\t\t<title>wherever é</title>\n\t</head>\n\t<body>${'x'.repeat(2000)}</body>\n</html>\n`;
const MARK = '<meta name="wherever-widgets" content="locked" />';

let harness: Harness;
let dir = '';
let configFile = '';

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-page-rule-'));
  fs.writeFileSync(path.join(dir, 'index.html'), PAGE);
  fs.writeFileSync(path.join(dir, 'app.js'), '1');
  harness = await startHarness({ env: { WHEREVER_TEST_STATIC_DIR: dir } });
  configFile = path.join(path.dirname(harness.agentDir), 'wherever-config', 'config.json');
}, 40_000);

afterAll(async () => {
  await harness?.cleanup();
  fs.rmSync(dir, { recursive: true, force: true });
});

const get = (url: string, headers: Record<string, string> = {}) =>
  new Promise<{ headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${harness.port}${url}`, { headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      })
      .on('error', reject);
  });

describe('the page rule for widgets', () => {
  it.each([
    ['no config file', null],
    ['an empty config', '{}'],
    ['widgets.enabled: false', '{"widgets":{"enabled":false}}'],
    ['widgets without enabled', '{"widgets":{}}'],
    ['a value that is not exactly true', '{"widgets":{"enabled":"yes"}}'],
    ['a config that is null', 'null'],
    ['a config that does not parse', '{"widgets":{"enabled":true}'],
  ])('is absent, and the page unchanged, with %s', async (_, config) => {
    fs.rmSync(configFile, { force: true });
    if (config !== null) fs.writeFileSync(configFile, config);
    for (const url of ['/', '/index.html', '/some/route']) {
      const r = await get(url);
      expect(r.body).toBe(PAGE);
      expect(Object.keys(r.headers).sort()).toEqual([
        'access-control-allow-headers',
        'access-control-allow-methods',
        'access-control-allow-origin',
        'cache-control',
        'connection',
        'content-type',
        'date',
        'keep-alive',
        'transfer-encoding',
        'vary',
      ]);
    }
  });

  it('is on every page, with the mark, when widgets are on, without a restart', async () => {
    fs.writeFileSync(configFile, '{"widgets":{"enabled":true}}');
    for (const url of ['/', '/index.html', '/some/route']) {
      const r = await get(url);
      expect(r.headers['content-security-policy']).toBe(WIDGET_PAGE_RULE);
      expect(r.body).toBe(PAGE.replace('<head>', `<head>${MARK}`));
    }
    // The compressed answer is another code path.
    expect((await get('/', { 'Accept-Encoding': 'gzip' })).headers).toMatchObject({
      'content-encoding': 'gzip',
      'content-security-policy': WIDGET_PAGE_RULE,
    });
    expect((await get('/app.js')).headers['content-security-policy']).toBeUndefined();
    expect((await get('/health')).headers['content-security-policy']).toBeUndefined();
  });

  it('finds the head of the real page', () => {
    const app = fs.readFileSync(path.resolve(import.meta.dirname, '../../web/src/app.html'), 'utf8');
    expect(app.split('<head>').length).toBe(2);
  });
});
