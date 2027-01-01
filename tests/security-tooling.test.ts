import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// These build-only scripts also run under plain Node in CI.
// @ts-expect-error JavaScript tooling deliberately has no runtime TypeScript dependency.
import { credentialFindings, inspectBuild } from '../scripts/check-build-security.mjs';
// @ts-expect-error JavaScript tooling deliberately has no runtime TypeScript dependency.
import { inventoryComponents } from '../scripts/dependency-inventory.mjs';

test('bundle credential check catches privileged tokens without returning their values', () => {
  const secret = 'sb_secret_' + 'fixture'.repeat(6);
  const legacy = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.synthetic`;
  const rules = credentialFindings(`const first='${secret}';const second='${legacy}'`);
  assert.deepEqual(rules.sort(), ['legacy-service-role-token', 'supabase-secret-key']);
  assert.ok(!JSON.stringify(rules).includes(secret));
  const anon = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url')}.synthetic`;
  assert.deepEqual(credentialFindings(`sb_publishable_fixture ${anon}`), []);
  assert.deepEqual(credentialFindings('private-hmac-value', { ECO_RATE_LIMIT_SECRET: 'private-hmac-value' }), ['environment:ECO_RATE_LIMIT_SECRET']);
});

test('build check blocks leaked files, source maps, symlinks and excessive payloads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eco-build-check-'));
  const budgets = { maxJavaScriptGzipBytes: 1000, maxCssGzipBytes: 1000, maxTotalBuildBytes: 10000 };
  try {
    await writeFile(join(root, 'index.html'), '<html></html>');
    await mkdir(join(root, 'assets'));
    await writeFile(join(root, 'assets', 'app.js'), 'export const okay=true;');
    assert.equal((await inspectBuild(root, budgets)).findings.length, 0);
    const startup = (await inspectBuild(root, budgets)).metrics.coreJavaScriptGzipBytes;
    const limits = { ...budgets, maxStartupJavaScriptGzipBytes: startup };
    await writeFile(join(root, 'assets', 'EmailBatchDialog-abc.js'), 'export const batch=true;');
    const lazy = await inspectBuild(root, limits);
    assert.equal(lazy.metrics.startupJavaScriptGzipBytes, startup);
    assert.ok(lazy.metrics.coreJavaScriptGzipBytes > startup);
    const multiple = join(root, 'assets', 'MultipleDialog-abc.js');
    await writeFile(multiple, 'export const multiple=true;');
    const splitReport = await inspectBuild(root, {...limits,maxOptionalMultipleGzipBytes:1});
    assert.ok(splitReport.findings.some(f => f.rule === 'budget:optionalMultipleGzipBytes'));
    assert.equal(splitReport.metrics.coreJavaScriptGzipBytes, lazy.metrics.coreJavaScriptGzipBytes);
    await rm(multiple);
    const remote = join(root, 'assets', 'Remote-abc.js'), css = join(root, 'assets', 'Remote-def.css');
    await writeFile(remote, 'export const remote=true;');
    await writeFile(css, '.remote{display:flex}');
    const remoteReport = await inspectBuild(root, limits);
    assert.ok(remoteReport.findings.some(f => f.rule === 'budget:optionalRemoteGzipBytes'));
    assert.equal(remoteReport.metrics.startupJavaScriptGzipBytes, startup);
    const remoteCap = { ...limits, maxCssGzipBytes: 1, maxOptionalRemoteGzipBytes: remoteReport.metrics.optionalRemoteGzipBytes };
    assert.deepEqual((await inspectBuild(root, remoteCap)).findings, []);
    await writeFile(join(root, 'index.html'), '<link rel="modulepreload" href="/assets/Remote-abc.js"><link rel="stylesheet" href="/assets/Remote-def.css">');
    assert.deepEqual((await inspectBuild(root, remoteCap)).findings.map(f => f.rule), ['budget:startupJavaScriptGzipBytes','budget:cssGzipBytes']);
    await rm(remote); await rm(css);
    await writeFile(join(root, 'index.html'), '<html></html>');
    const setup = join(root, 'assets', 'SpeedBoardSetup-abc.js');
    await writeFile(setup, 'export const setup=true;');
    const board = await inspectBuild(root, limits);
    assert.ok(board.findings.some(f => f.rule === 'budget:optionalSpeedBoardGzipBytes'));
    assert.equal(board.metrics.startupJavaScriptGzipBytes, startup);
    assert.equal(board.metrics.javaScriptGzipBytes, lazy.metrics.javaScriptGzipBytes + board.metrics.optionalSpeedBoardGzipBytes);
    const scoped = { ...limits, maxOptionalSpeedBoardGzipBytes: board.metrics.optionalSpeedBoardGzipBytes };
    assert.deepEqual((await inspectBuild(root, scoped)).findings, []);
    await writeFile(join(root, 'index.html'), '<link rel="modulepreload" href="/assets/SpeedBoardSetup-abc.js">');
    assert.ok((await inspectBuild(root, scoped)).findings.some(f => f.rule === 'budget:startupJavaScriptGzipBytes'));
    await rm(setup);
    const management = join(root, 'assets', 'UsersAccess-abc.js');
    await writeFile(management, 'export const management=true;');
    const admin = await inspectBuild(root, limits);
    assert.ok(admin.findings.some(f => f.rule === 'budget:optionalUserAdminGzipBytes'));
    const cap = { ...limits, maxOptionalUserAdminGzipBytes: admin.metrics.optionalUserAdminGzipBytes };
    assert.deepEqual((await inspectBuild(root, cap)).findings, []);
    await writeFile(join(root, 'index.html'), '<link rel="modulepreload" href="/assets/UsersAccess-abc.js">');
    assert.ok((await inspectBuild(root, cap)).findings.some(f => f.rule === 'budget:startupJavaScriptGzipBytes'));
    await rm(management);
    const reports = join(root, 'assets', 'ParserReports-abc.js');
    await writeFile(reports, 'export const reports=true;');
    const parser = await inspectBuild(root, limits);
    assert.ok(parser.findings.some(f => f.rule === 'budget:optionalParserReportsGzipBytes'));
    const reportsCap = { ...limits, maxOptionalParserReportsGzipBytes: parser.metrics.optionalParserReportsGzipBytes };
    assert.deepEqual((await inspectBuild(root, reportsCap)).findings, []);
    await writeFile(join(root, 'index.html'), '<link rel="modulepreload" href="/assets/ParserReports-abc.js">');
    assert.ok((await inspectBuild(root, reportsCap)).findings.some(f => f.rule === 'budget:startupJavaScriptGzipBytes'));
    await rm(reports);
    for (const component of ['AccountSetupPrompt', 'PasswordSettings']) {
      const prompt = join(root, 'assets', component + '-abc.js');
      await writeFile(prompt, 'export const setup=true;');
      assert.ok((await inspectBuild(root, limits)).findings.some(f => f.rule === 'setup:mustBeBundled'));
      await rm(prompt);
    }
    const editor = join(root, 'assets', 'KnowledgeTableEditor-abc.js');
    await writeFile(editor, 'export const table=true;');
    const table = await inspectBuild(root, limits);
    assert.ok(table.findings.some(f => f.rule === 'budget:optionalTableEditorGzipBytes'));
    const editorCap = { ...limits, maxOptionalTableEditorGzipBytes: table.metrics.optionalTableEditorGzipBytes };
    assert.deepEqual((await inspectBuild(root, editorCap)).findings, []);
    await writeFile(join(root, 'index.html'), '<link rel="modulepreload" href="/assets/KnowledgeTableEditor-abc.js">');
    assert.ok((await inspectBuild(root, editorCap)).findings.some(f => f.rule === 'budget:startupJavaScriptGzipBytes'));
    await rm(editor);
    await writeFile(join(root, 'index.html'), '<script src="/assets/EmailBatchDialog-abc.js"></script>');
    assert.ok((await inspectBuild(root, limits)).findings.some(f => f.rule === 'budget:startupJavaScriptGzipBytes'));
    await writeFile(join(root, '.env.local'), 'fixture');
    await writeFile(join(root, 'assets', 'app.js.map'), '{}');
    await symlink(join(root, 'index.html'), join(root, 'linked.html'));
    const report = await inspectBuild(root, { ...budgets, maxJavaScriptGzipBytes: 1 });
    assert.deepEqual(new Set(report.findings.map((finding: { rule: string }) => finding.rule)), new Set(['private-build-path', 'public-source-map', 'build-symlink', 'budget:javaScriptGzipBytes']));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('dependency inventory preserves transitive versions, deduplicates and strips local paths', () => {
  const components = inventoryComponents([{ devDependencies: { tool: { version: '1.0.0', dependencies: { shared: { version: '2.0.0' } } } }, dependencies: { '@scope/app': { version: '3.0.0', path: '/private/fixture', dependencies: { shared: { version: '2.0.0' }, old: { version: '1.0.0' } } } } }]);
  assert.equal(components.length, 4);
  assert.equal(components.find((component: { name: string }) => component.name === 'shared').properties[0].value, 'runtime');
  assert.equal(components.find((component: { name: string }) => component.name === '@scope/app').purl, 'pkg:npm/%40scope/app@3.0.0');
  assert.ok(!JSON.stringify(components).includes('/private/fixture'));
  assert.throws(() => inventoryComponents([{ dependencies: { broken: {} } }]), /Unresolved/);
});
