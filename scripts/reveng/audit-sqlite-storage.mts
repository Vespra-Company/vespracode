/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

interface IDbItemRow {
	readonly key: string;
	readonly bytes: number;
	readonly preview: string;
}

interface IStaticStorageCall {
	readonly key: string;
	readonly keyIsLiteral: boolean;
	readonly method: string;
	readonly scope: string | null;
	readonly target: string | null;
	readonly ownerClass: string | null;
	readonly file: string;
	readonly line: number;
	readonly subLayer: string;
}

const repoRoot = process.cwd();
const dbOutDir = path.join(repoRoot, '.reveng-dumps', 'db');
fs.mkdirSync(dbOutDir, { recursive: true });

function walkForDbFiles(dir: string, acc: string[] = []): string[] {
	if (!fs.existsSync(dir)) {
		return acc;
	}
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			walkForDbFiles(full, acc);
		} else if (entry.isFile() && (entry.name.endsWith('.vscdb') || entry.name.endsWith('.db'))) {
			acc.push(full);
		}
	}
	return acc;
}

function querySqliteJson(dbPath: string, sql: string): Array<Record<string, unknown>> {
	try {
		const out = cp.execFileSync('sqlite3', ['-json', dbPath, sql], {
			encoding: 'utf8',
			maxBuffer: 32 * 1024 * 1024,
		}).trim();
		return out ? (JSON.parse(out) as Array<Record<string, unknown>>) : [];
	} catch {
		return [];
	}
}

function querySqliteTableText(dbPath: string, sql: string): string {
	try {
		return cp.execFileSync('sqlite3', [dbPath, sql], {
			encoding: 'utf8',
			maxBuffer: 32 * 1024 * 1024,
		});
	} catch (err) {
		return `ERROR: ${String(err)}`;
	}
}

function main(): void {
	const liveRunsPath = '/tmp/reveng-tools/live-runs.json';
	const searchRoots: Array<{ label: string; rootDir: string }> = [];

	if (fs.existsSync(liveRunsPath)) {
		const runs = JSON.parse(fs.readFileSync(liveRunsPath, 'utf8')) as {
			workbench?: { runDir: string };
			agents?: { runDir: string };
		};
		if (runs.workbench?.runDir) {
			searchRoots.push({ label: 'workbench', rootDir: runs.workbench.runDir });
		}
		if (runs.agents?.runDir) {
			searchRoots.push({ label: 'agents', rootDir: runs.agents.runDir });
		}
	}

	const discoveredDbs: Array<{
		label: string;
		relPath: string;
		absPath: string;
		sizeBytes: number;
		tables: string[];
		itemCount: number;
		items: IDbItemRow[];
	}> = [];

	const agentHostSchemas: Array<{
		label: string;
		relPath: string;
		tables: Array<{ name: string; sql: string; rowCount: number }>;
	}> = [];

	for (const { label, rootDir } of searchRoots) {
		const dbFiles = walkForDbFiles(rootDir).sort();
		for (const dbFile of dbFiles) {
			const relPath = path.relative(rootDir, dbFile).replaceAll('\\', '/');
			const stat = fs.statSync(dbFile);
			const tableRows = querySqliteJson(dbFile, 'SELECT name, sql FROM sqlite_master WHERE type=\'table\' ORDER BY name;');
			const tables = tableRows.map(r => String(r.name ?? ''));

			if (tables.includes('ItemTable')) {
				const rows = querySqliteJson(
					dbFile,
					'SELECT key, length(value) AS bytes, substr(CAST(value AS TEXT), 1, 250) AS preview FROM ItemTable ORDER BY key;'
				);
				const items: IDbItemRow[] = rows.map(r => ({
					key: String(r.key ?? ''),
					bytes: Number(r.bytes ?? 0),
					preview: String(r.preview ?? ''),
				}));
				discoveredDbs.push({
					label,
					relPath,
					absPath: dbFile,
					sizeBytes: stat.size,
					tables,
					itemCount: items.length,
					items,
				});

				const safeSlug = `${label}-${relPath.replaceAll('/', '__').replace(/\.vscdb$/, '')}`;
				const txtDump = querySqliteTableText(
					dbFile,
					'SELECT key, length(value) AS bytes, substr(CAST(value AS TEXT), 1, 250) AS preview FROM ItemTable ORDER BY key;'
				);
				fs.writeFileSync(path.join(dbOutDir, `${safeSlug}.txt`), txtDump);

				if (label === 'workbench' && relPath === 'user-data/User/globalStorage/state.vscdb') {
					fs.writeFileSync(path.join(dbOutDir, 'global-state-vscdb.txt'), txtDump);
				}
			}

			if (dbFile.endsWith('agent-host.db') || dbFile.endsWith('session.db')) {
				const tableDetails = tableRows.map(t => {
					const tName = String(t.name ?? '');
					const countRes = querySqliteJson(dbFile, `SELECT COUNT(*) AS cnt FROM "${tName}";`);
					return {
						name: tName,
						sql: String(t.sql ?? ''),
						rowCount: Number(countRes[0]?.cnt ?? 0),
					};
				});
				agentHostSchemas.push({
					label,
					relPath,
					tables: tableDetails,
				});
			}
		}
	}

	// Cross-reference live persisted keys against static IStorageService calls
	const staticPath = path.join(dbOutDir, 'static-storage-keys.json');
	const staticData = fs.existsSync(staticPath)
		? (JSON.parse(fs.readFileSync(staticPath, 'utf8')) as { calls: IStaticStorageCall[] })
		: { calls: [] };

	const exactOwnerMap = new Map<string, IStaticStorageCall[]>();
	for (const call of staticData.calls) {
		if (call.keyIsLiteral) {
			const list = exactOwnerMap.get(call.key) ?? [];
			list.push(call);
			exactOwnerMap.set(call.key, list);
		}
	}

	const uniqueLiveKeys = new Map<string, {
		key: string;
		seenInDatabases: string[];
		maxBytes: number;
		samplePreview: string;
		matchedOwners: Array<{ ownerClass: string | null; method: string; scope: string | null; target: string | null; location: string }>;
		inferredSubsystem: string;
	}>();

	for (const db of discoveredDbs) {
		const dbTag = `${db.label}:${db.relPath}`;
		for (const item of db.items) {
			const existing = uniqueLiveKeys.get(item.key);
			if (existing) {
				if (!existing.seenInDatabases.includes(dbTag)) {
					existing.seenInDatabases.push(dbTag);
				}
				if (item.bytes > existing.maxBytes) {
					existing.maxBytes = item.bytes;
				}
				continue;
			}

			let owners = exactOwnerMap.get(item.key) ?? [];
			if (owners.length === 0) {
				// Prefix match for dynamic keys like memento/<id>, workbench.view.<id>.state, secret://...
				const baseKey = item.key.replace(/^memento\//, '');
				owners = staticData.calls.filter(c => c.keyIsLiteral && (c.key === baseKey || (c.key.length >= 6 && item.key.startsWith(c.key))));
			}

			let inferredSubsystem = 'workbench/general';
			if (item.key === 'sessions.projects.relayContexts') {
				inferredSubsystem = 'vespra/ProjectsService (Relay Contexts)';
			} else if (item.key.startsWith('memento/')) {
				inferredSubsystem = 'workbench/Memento UI component state';
			} else if (item.key.startsWith('workbench.')) {
				inferredSubsystem = 'workbench/layout-views-parts';
			} else if (item.key.startsWith('sessions.') || item.key.startsWith('agentSessions.')) {
				inferredSubsystem = 'sessions/Agents Window state';
			} else if (item.key.startsWith('chat.')) {
				inferredSubsystem = 'workbench/contrib/chat';
			} else if (item.key.startsWith('extensions') || item.key.includes('extension')) {
				inferredSubsystem = 'platform/extensionManagement';
			} else if (item.key.startsWith('colorTheme') || item.key.includes('Theme') || item.key.includes('Icon')) {
				inferredSubsystem = 'workbench/services/themes (Vespra Relay)';
			} else if (item.key.startsWith('secret://')) {
				inferredSubsystem = 'platform/secrets (SafeStorage encrypted)';
			}

			uniqueLiveKeys.set(item.key, {
				key: item.key,
				seenInDatabases: [dbTag],
				maxBytes: item.bytes,
				samplePreview: item.preview,
				matchedOwners: owners.slice(0, 6).map(o => ({
					ownerClass: o.ownerClass,
					method: o.method,
					scope: o.scope,
					target: o.target,
					location: `${o.file}:${o.line}`,
				})),
				inferredSubsystem,
			});
		}
	}

	// Group static storage calls by StorageScope & StorageTarget
	const byScope: Record<string, number> = {};
	const byTarget: Record<string, number> = {};
	for (const c of staticData.calls) {
		const sc = c.scope ?? 'UNSPECIFIED';
		byScope[sc] = (byScope[sc] ?? 0) + 1;
		if (c.target) {
			byTarget[c.target] = (byTarget[c.target] ?? 0) + 1;
		}
	}

	const report = {
		generatedAt: new Date().toISOString(),
		liveSqliteDatabasesAudited: discoveredDbs.length,
		databases: discoveredDbs.map(d => ({
			label: d.label,
			relPath: d.relPath,
			sizeBytes: d.sizeBytes,
			tables: d.tables,
			itemCount: d.itemCount,
		})),
		agentHostSqliteDatabases: agentHostSchemas,
		uniqueLiveVscdbKeysCount: uniqueLiveKeys.size,
		staticStorageCallSitesCount: staticData.calls.length,
		staticCallsByScope: byScope,
		staticCallsByTarget: byTarget,
		vespraSpecificStaticCalls: staticData.calls.filter(
			c => c.key.includes('relayContexts') || c.file.includes('projectsService') || c.file.includes('sessionsSetUp')
		),
		liveKeysCrossReference: Array.from(uniqueLiveKeys.values()).sort((a, b) => a.key.localeCompare(b.key)),
	};

	fs.writeFileSync(path.join(dbOutDir, 'storage-cross-reference.json'), JSON.stringify(report, null, 2));
	console.log(JSON.stringify({
		liveDbs: report.databases,
		agentHostDbTablesCount: agentHostSchemas.map(a => ({ relPath: a.relPath, tables: a.tables.length })),
		uniqueLiveKeys: report.uniqueLiveVscdbKeysCount,
		staticCallsByScope: report.staticCallsByScope,
		staticCallsByTarget: report.staticCallsByTarget,
		vespraSpecificStaticCalls: report.vespraSpecificStaticCalls,
	}, null, 2));
}

main();
