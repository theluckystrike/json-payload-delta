import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian-test-mocks/obsidian';
import JsonPayloadDeltaPlugin from '../src/main';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/settings';
import { SPONSORS, bindPro, isPro, resetPro } from '../src/pro';
import { compareJson, compareText, fence, parseIgnore, parseStrict, report } from '../src/delta';
import manifest from '../manifest.json';
afterEach(resetPro);
function plugin(files = { 'old.json': '{}', 'new.json': '{"a":null}' }) {
	const app = App.createConfigured__({ files });
	return new JsonPayloadDeltaPlugin(app as never, manifest as never);
}
function pro(on: boolean) { bindPro({ isPro: () => on, onChange: () => () => undefined } as never); }
describe('vault workflow and Pro guard', () => {
	it('loads defaults and repairs bad settings', async () => {
		const p = plugin(); await p.loadSettings(); expect(p.settings).toEqual(DEFAULT_SETTINGS);
		expect(normalizeSettings({ profiles: [null, {}, { name: 'x', oldPath: 'a', newPath: 'b', ignore: ['/bad~'] }] })).toEqual(DEFAULT_SETTINGS);
	});
	it('blocks saving profiles without Pro and keeps free comparison available', async () => {
		const p = plugin(); expect(isPro()).toBe(false);
		await expect(p.saveProfile({ name: 'x', oldPath: 'old.json', newPath: 'new.json', ignore: [] })).rejects.toThrow('Pro');
		expect((await p.compare('old.json', 'new.json')).delta.rows).toHaveLength(1);
	});
	it('stores named pairs, applies ignored paths, and rejects profile use after Pro is off', async () => {
		const p = plugin(); pro(true);
		vi.spyOn(p, 'saveData').mockResolvedValue(undefined);
		await p.saveProfile({ name: 'Sample', oldPath: 'old.json', newPath: 'new.json', ignore: ['/a'] });
		expect((await p.compare('old.json', 'new.json', 'Sample')).delta.rows).toEqual([]);
		pro(false);
		await expect(p.compare('old.json', 'new.json', 'Sample')).rejects.toThrow('Pro');
		expect((await p.compare('old.json', 'new.json')).delta.rows).toHaveLength(1);
		expect(p.settings.profiles).toHaveLength(1);
	});
	it('does not create a report for parse errors', async () => {
		const p = plugin({ 'old.json': '{}', 'new.json': '1e999' }); const create = vi.spyOn(p.app.vault, 'create');
		await expect(p.compare('old.json', 'new.json')).rejects.toThrow('Number limit'); expect(create).not.toHaveBeenCalled();
	});
	it('rejects a missing file and a non JSON file', async () => {
		const p = plugin(); await expect(p.compare('missing.json', 'new.json')).rejects.toThrow('Choose a JSON');
	});
	it('checks the sponsor terms', () => {
		expect(SPONSORS).toMatchObject({ clientId: 'Ov23lic5UPGPZqhBlBGg', minMonthlyUsd: 5, oneTimeUsd: 15, sponsorLogin: 'theluckystrike' });
	});
	it('escapes report source paths and uses fences longer than input runs', () => {
		expect(fence('```\n<img>')).toBe('````\n```\n<img>\n````');
		expect(report({ rows: [], incomplete: false }, 'a#x].json', 'b (2).json')).toContain('a%23x%5D.json');
		expect(parseIgnore('/a~1b\n/a~1b')).toEqual(['/a~1b']); expect(() => parseIgnore('/bad~2')).toThrow('JSON Pointer');
	});
	it('handles UTF-8 BOM, CRLF/CR ignore lists, NaN values, and empty inputs defensively', () => {
		expect(parseStrict('\uFEFF{"a":1}')).toEqual({ a: 1 });
		expect(compareText('\uFEFF{"a":1}', '{"a":2}').rows).toEqual([{ kind: 'changed', path: '/a', old: 1, new: 2 }]);
		expect(() => parseStrict(null as unknown as string)).toThrow('Invalid strict JSON');
		expect(parseIgnore('\uFEFF/a\r\n/b\r/c\n\n')).toEqual(['/a', '/b', '/c']);
		expect(parseIgnore(null as unknown as string)).toEqual([]);
		expect(compareJson(Number.NaN as unknown as number, Number.NaN as unknown as number).rows).toEqual([]);
	});
	it('normalizes Windows backslash paths in reports, profiles, and settings', async () => {
		const p = plugin({ 'dir/old.json': '{"a":1}', 'dir/new.json': '{"a":2}' });
		pro(true);
		vi.spyOn(p, 'saveData').mockResolvedValue(undefined);
		await p.saveProfile({ name: '  WinPair  ', oldPath: 'dir\\old.json', newPath: 'dir\\new.json', ignore: [] });
		expect(p.settings.profiles[0]).toEqual({ name: 'WinPair', oldPath: 'dir/old.json', newPath: 'dir/new.json', ignore: [] });
		expect((await p.compare('dir\\old.json', 'dir\\new.json', 'WinPair')).delta.rows).toHaveLength(1);
		expect(report({ rows: [], incomplete: false }, 'dir\\old.json', 'dir\\new.json')).toContain('[Old source](<dir/old.json>)');
		expect(normalizeSettings({ profiles: [{ name: ' P ', oldPath: '.\\dir\\old.json', newPath: '/dir\\new.json', ignore: [] }] })).toEqual({
			profiles: [{ name: 'P', oldPath: 'dir/old.json', newPath: 'dir/new.json', ignore: [] }],
		});
		await expect(p.compare('   ', 'dir/new.json')).rejects.toThrow('Choose a JSON');
	});
	it('guards lifecycle when onunload runs with an active modal or pending onload', async () => {
		const p = plugin();
		const close = vi.fn();
		p.modal = { close } as never;
		p.onunload();
		expect(close).toHaveBeenCalledTimes(1);
		expect(p.modal).toBeNull();
		expect(p.pro).toBeNull();

		const p2 = plugin();
		let resolveLoad!: (value: unknown) => void;
		vi.spyOn(p2, 'loadData').mockReturnValue(new Promise((resolve) => { resolveLoad = resolve; }));
		const addCommand = vi.spyOn(p2, 'addCommand');
		const addSettingTab = vi.spyOn(p2, 'addSettingTab');
		const loading = p2.onload();
		p2.onunload();
		resolveLoad(null);
		await loading;
		expect(addCommand).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'compare' }));
		expect(addSettingTab).not.toHaveBeenCalled();
		expect(p2.pro).toBeNull();
	});
});
