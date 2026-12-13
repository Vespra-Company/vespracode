/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

interface IPackageSummary {
	readonly path: string;
	readonly name: string | null;
	readonly version: string | null;
	readonly license: string;
	readonly main: string | null;
	readonly browser: string | null;
	readonly activationEvents: readonly string[];
	readonly enabledApiProposals: readonly string[];
	readonly contributesKeys: readonly string[];
	readonly dependencies: readonly string[];
	readonly devDependencies: readonly string[];
}

interface IEndpointHit {
	readonly file: string;
	readonly line: number;
	readonly category: string;
	readonly domain: string;
}

interface IForkDeltaFile {
	readonly status: string;
	readonly path: string;
	readonly oldPath?: string;
	readonly additions: number;
	readonly deletions: number;
	readonly featureGroup: string;
	readonly layer: string;
	readonly upstreamConflictRisk: 'none' | 'low' | 'medium' | 'high';
	readonly modifiedHunkRanges: readonly string[];
}

const repoRoot = process.cwd();
const prescanDir = path.join(repoRoot, '.reveng-dumps', 'prescan');
fs.mkdirSync(prescanDir, { recursive: true });

const SKIP_DIRS = new Set([
	'node_modules',
	'.git',
	'.reveng-dumps',
	'out',
	'out-build',
	'out-vscode',
	'.build',
	'dist',
	'.playwright-cli',
	'.playwright-mcp',
]);

function walkRepo(dir: string, results: string[] = []): string[] {
	if (!fs.existsSync(dir)) {
		return results;
	}
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (SKIP_DIRS.has(entry.name)) {
			continue;
		}
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			walkRepo(full, results);
		} else if (entry.isFile()) {
			results.push(path.relative(repoRoot, full).replaceAll('\\', '/'));
		}
	}
	return results;
}

const ENDPOINT_PATTERNS: ReadonlyArray<{ readonly category: string; readonly domain: string }> = [
	{ category: 'ms-telemetry', domain: 'vortex.data.microsoft.com' },
	{ category: 'ms-telemetry', domain: 'mobile.events.data.microsoft.com' },
	{ category: 'ms-telemetry', domain: 'dc.services.visualstudio.com' },
	{ category: 'ms-telemetry', domain: 'rink.hockeyapp.net' },
	{ category: 'ms-telemetry', domain: 'vscodetelemetry.azurewebsites.net' },
	{ category: 'ms-telemetry', domain: 'in.appcenter.ms' },
	{ category: 'ms-experimentation', domain: 'exp-tas.com' },
	{ category: 'ms-cdn-update', domain: 'az764295.vo.msecnd.net' },
	{ category: 'ms-cdn-update', domain: 'vscode.blob.core.windows.net' },
	{ category: 'ms-cdn-update', domain: 'update.code.visualstudio.com' },
	{ category: 'ms-cdn-webview', domain: 'vscode-cdn.net' },
	{ category: 'ms-marketplace', domain: 'marketplace.visualstudio.com' },
	{ category: 'ms-docs-links', domain: 'code.visualstudio.com' },
	{ category: 'ms-docs-links', domain: 'aka.ms/' },
	{ category: 'github-copilot', domain: 'api.github.com/copilot' },
	{ category: 'github-copilot', domain: 'githubcopilot.com' },
	{ category: 'azure-infra', domain: 'pkgs.dev.azure.com' },
	{ category: 'openvsx', domain: 'open-vsx.org' },
	{ category: 'vespra', domain: 'vespra.cloud' },
	{ category: 'vespra', domain: 'vespra-company/vespracode' },
];

const PERMISSIVE_LICENSES = new Set([
	'MIT',
	'ISC',
	'Apache-2.0',
	'BSD-2-Clause',
	'BSD-3-Clause',
	'0BSD',
	'CC0-1.0',
	'CC-BY-4.0',
	'Unlicense',
	'BlueOak-1.0.0',
	'Python-2.0',
]);

function classifyFeatureGroup(filePath: string): string {
	if (
		filePath.includes('projects') ||
		filePath.includes('projectHome') ||
		filePath.includes('projectCommands') ||
		filePath === 'src/vs/workbench/contrib/sessions/browser/views/sessionsView.ts' ||
		filePath.includes('vespra-projects')
	) {
		return 'vespra-projects-relay-contexts';
	}
	if (
		filePath.includes('theme-vespra-relay') ||
		filePath.includes('colorThemeData') ||
		filePath.includes('configurationDefaults') ||
		filePath.includes('themeConfiguration')
	) {
		return 'vespra-relay-theme';
	}
	if (
		filePath.startsWith('src/vs/sessions/') ||
		filePath.startsWith('src/vs/workbench/contrib/sessions/')
	) {
		return 'agents-window-branding-and-ux';
	}
	if (
		filePath.includes('encryption') ||
		filePath.includes('secrets') ||
		filePath === 'src/mainImpl.ts' ||
		filePath.includes('keyring') ||
		filePath.includes('password')
	) {
		return 'linux-secret-storage-and-auth';
	}
	if (
		filePath === 'product.json' ||
		filePath.startsWith('resources/') ||
		filePath.includes('telemetry') ||
		filePath.includes('extensionGallery') ||
		filePath.includes('open-vsx')
	) {
		return 'product-identity-openvsx-and-telemetry';
	}
	if (
		filePath.startsWith('docs/vespra/') ||
		filePath === 'AGENTS.md' ||
		filePath.startsWith('.cursor/') ||
		filePath.startsWith('.github/') ||
		filePath.startsWith('.agents/')
	) {
		return 'vespra-docs-and-governance';
	}
	if (filePath.startsWith('extensions/markdown')) {
		return 'markdown-editor-defaults';
	}
	return 'other-fork-adaptation';
}

function classifyLayer(filePath: string): string {
	if (filePath.startsWith('src/vs/platform/agentHost/')) {
		return 'vs/platform/agentHost';
	}
	const vsMatch = /^src\/vs\/([^/]+)\//.exec(filePath);
	if (vsMatch) {
		return `vs/${vsMatch[1]}`;
	}
	if (filePath.startsWith('extensions/')) {
		return 'extensions';
	}
	if (filePath.startsWith('build/')) {
		return 'build';
	}
	if (filePath.startsWith('docs/')) {
		return 'docs';
	}
	return 'root-and-config';
}

function runGit(args: readonly string[]): string {
	return cp.execFileSync('git', args, {
		cwd: repoRoot,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	}).trim();
}

function main(): void {
	const allFiles = walkRepo(repoRoot);
	const vsSubdirs = fs.readdirSync(path.join(repoRoot, 'src', 'vs'), { withFileTypes: true })
		.filter(d => d.isDirectory())
		.map(d => d.name)
		.sort();

	const layerFileCounts: Record<string, number> = {};
	for (const f of allFiles) {
		const layer = classifyLayer(f);
		layerFileCounts[layer] = (layerFileCounts[layer] ?? 0) + 1;
	}

	const packageFiles = allFiles.filter(f => f.endsWith('/package.json') || f === 'package.json').sort();
	const packagesSummary: IPackageSummary[] = [];
	const nonPermissivePackages: Array<{ file: string; name: string | null; license: string; private: boolean }> = [];

	for (const pf of packageFiles) {
		try {
			const raw = fs.readFileSync(path.join(repoRoot, pf), 'utf8');
			const pkg = JSON.parse(raw) as Record<string, unknown>;
			const lic = typeof pkg.license === 'string'
				? pkg.license
				: JSON.stringify(pkg.license ?? 'UNSPECIFIED');
			const contributes = (pkg.contributes && typeof pkg.contributes === 'object')
				? Object.keys(pkg.contributes as Record<string, unknown>)
				: [];
			const dependencies = (pkg.dependencies && typeof pkg.dependencies === 'object')
				? Object.keys(pkg.dependencies as Record<string, unknown>)
				: [];
			const devDependencies = (pkg.devDependencies && typeof pkg.devDependencies === 'object')
				? Object.keys(pkg.devDependencies as Record<string, unknown>)
				: [];
			packagesSummary.push({
				path: pf,
				name: typeof pkg.name === 'string' ? pkg.name : null,
				version: typeof pkg.version === 'string' ? pkg.version : null,
				license: lic,
				main: typeof pkg.main === 'string' ? pkg.main : null,
				browser: typeof pkg.browser === 'string' ? pkg.browser : null,
				activationEvents: Array.isArray(pkg.activationEvents) ? (pkg.activationEvents as string[]) : [],
				enabledApiProposals: Array.isArray(pkg.enabledApiProposals) ? (pkg.enabledApiProposals as string[]) : [],
				contributesKeys: contributes,
				dependencies,
				devDependencies,
			});
			if (!PERMISSIVE_LICENSES.has(lic)) {
				nonPermissivePackages.push({
					file: pf,
					name: typeof pkg.name === 'string' ? pkg.name : null,
					license: lic,
					private: Boolean(pkg.private),
				});
			}
		} catch {
			// Ignore malformed fixture package.json files in test workspaces
		}
	}

	const proposedApis = allFiles.filter(f => f.includes('vscode.proposed.') && f.endsWith('.d.ts')).sort();
	const nativeFiles = allFiles.filter(f => /\.(cpp|c|h|rs|gyp|node|sh|bat|ps1)$/.test(f)).sort();
	const productJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'product.json'), 'utf8')) as Record<string, unknown>;

	const prescanReport = {
		timestamp: new Date().toISOString(),
		version: (JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string }).version,
		totalSourceFilesScanned: allFiles.length,
		vsLayers: vsSubdirs,
		hasAgentHostSubsystem: fs.existsSync(path.join(repoRoot, 'src/vs/platform/agentHost')),
		layerFileCounts,
		productConfig: {
			nameShort: productJson.nameShort,
			nameLong: productJson.nameLong,
			applicationName: productJson.applicationName,
			dataFolderName: productJson.dataFolderName,
			sharedDataFolderName: productJson.sharedDataFolderName,
			serverDataFolderName: productJson.serverDataFolderName,
			urlProtocol: productJson.urlProtocol,
			enableTelemetry: productJson.enableTelemetry,
			enabledTelemetryLevels: productJson.enabledTelemetryLevels,
			removeTelemetryMachineId: productJson.removeTelemetryMachineId,
			extensionsGallery: productJson.extensionsGallery ?? 'NOT_CONFIGURED',
			defaultChatAgentExtensionId: (productJson.defaultChatAgent as Record<string, unknown> | undefined)?.extensionId ?? null,
		},
		proposedApiCount: proposedApis.length,
		proposedApis,
		packageCount: packagesSummary.length,
		nativeAndScriptFilesCount: nativeFiles.length,
		nativeAndScriptFiles: nativeFiles,
	};

	fs.writeFileSync(path.join(prescanDir, 'prescan-report.json'), JSON.stringify(prescanReport, null, 2));
	fs.writeFileSync(path.join(prescanDir, 'all-packages-manifest.json'), JSON.stringify(packagesSummary, null, 2));

	const endpointHits: IEndpointHit[] = [];
	const endpointSummaryByCategory: Record<string, number> = {};
	const endpointSummaryByDomain: Record<string, number> = {};
	const sessionsLayerEndpointHits: IEndpointHit[] = [];

	for (const f of allFiles) {
		if (!/\.(ts|mts|js|mjs|json|html|sh|ps1)$/.test(f)) {
			continue;
		}
		if (f.includes('/test/') || f.includes('/fixtures/')) {
			continue;
		}
		const content = fs.readFileSync(path.join(repoRoot, f), 'utf8');
		const lines = content.split('\n');
		for (let idx = 0; idx < lines.length; idx++) {
			const line = lines[idx];
			for (const pat of ENDPOINT_PATTERNS) {
				if (line.includes(pat.domain)) {
					const hit: IEndpointHit = {
						file: f,
						line: idx + 1,
						category: pat.category,
						domain: pat.domain,
					};
					endpointHits.push(hit);
					endpointSummaryByCategory[pat.category] = (endpointSummaryByCategory[pat.category] ?? 0) + 1;
					endpointSummaryByDomain[pat.domain] = (endpointSummaryByDomain[pat.domain] ?? 0) + 1;
					if (f.startsWith('src/vs/sessions/') || f.startsWith('src/vs/workbench/contrib/sessions/') || f.startsWith('src/vs/platform/agentHost/')) {
						sessionsLayerEndpointHits.push(hit);
					}
				}
			}
		}
	}

	const homeDir = os.homedir();
	const candidateConfigDirs = [
		path.join(homeDir, '.vespra'),
		path.join(homeDir, '.vespra-shared'),
		path.join(homeDir, '.vespra-server'),
		path.join(homeDir, '.config', 'Vespra'),
		path.join(homeDir, '.vscode-oss'),
		path.join(homeDir, '.vscode-oss-dev'),
	];
	const configDirAudit = candidateConfigDirs.map(dir => {
		const exists = fs.existsSync(dir);
		const extDir = path.join(dir, 'extensions');
		const installedMsOrGh = (exists && fs.existsSync(extDir))
			? fs.readdirSync(extDir).filter(n => n.startsWith('ms-') || n.startsWith('microsoft.') || n.startsWith('github.'))
			: [];
		return {
			dir,
			exists,
			installedMicrosoftOrGitHubExtensions: installedMsOrGh,
		};
	});

	const hygieneDiscrepancy = Boolean(productJson.extensionsGallery);

	const telemetryAudit = {
		timestamp: new Date().toISOString(),
		productJsonAudit: {
			enableTelemetry: productJson.enableTelemetry,
			enabledTelemetryLevels: productJson.enabledTelemetryLevels,
			removeTelemetryMachineId: productJson.removeTelemetryMachineId,
			aiConfig: productJson.aiConfig ?? 'CLEAN',
			msftInternalDomains: productJson.msftInternalDomains ?? 'CLEAN',
			tasConfig: productJson.tasConfig ?? 'CLEAN',
			extensionsGallery: productJson.extensionsGallery ?? 'CLEAN',
			extensionsGalleryHygieneNote: hygieneDiscrepancy
				? 'product.json defines OpenVSX extensionsGallery, whereas build/hygiene.ts line 96 still flags product.extensionsGallery on full-repo runs and ARCHITECTURE_BLUEPRINT.md ADR-5 still states no gallery is configured.'
				: 'consistent',
			webviewContentExternalBaseUrlTemplate: productJson.webviewContentExternalBaseUrlTemplate ?? 'CLEAN',
			defaultChatAgent: productJson.defaultChatAgent ?? 'CLEAN',
			builtInExtensions: productJson.builtInExtensions ?? [],
			linkProtectionTrustedDomains: productJson.linkProtectionTrustedDomains ?? 'CLEAN',
		},
		endpointSummaryByCategory,
		endpointSummaryByDomain,
		totalNonTestEndpointHits: endpointHits.length,
		sessionsAndAgentHostEndpointHitsCount: sessionsLayerEndpointHits.length,
		sessionsAndAgentHostEndpointHits: sessionsLayerEndpointHits,
		hardcodedEndpoints: endpointHits,
		nonPermissiveLicensePackageCount: nonPermissivePackages.length,
		nonPermissiveLicensePackages: nonPermissivePackages,
		localConfigDirectories: configDirAudit,
	};

	fs.writeFileSync(path.join(prescanDir, 'ms-telemetry-audit.json'), JSON.stringify(telemetryAudit, null, 2));

	const upstreamRef = 'refs/remotes/upstream-tag/1.150.0';
	const headRef = 'origin/main';
	const upstreamSha = runGit(['rev-parse', `${upstreamRef}^{commit}`]);
	const headSha = runGit(['rev-parse', headRef]);
	const mergeBaseSha = runGit(['merge-base', upstreamSha, headSha]);
	const mergeBaseSubject = runGit(['log', '-n', '1', '--oneline', mergeBaseSha]);

	const nameStatusRaw = runGit(['diff', '--name-status', '-M', upstreamSha, headSha]);
	const numstatRaw = runGit(['diff', '--numstat', '-M', upstreamSha, headSha]);

	const numstatMap = new Map<string, { additions: number; deletions: number }>();
	for (const line of numstatRaw.split('\n')) {
		if (!line) {
			continue;
		}
		const parts = line.split('\t');
		if (parts.length >= 3) {
			const add = parts[0] === '-' ? 0 : Number.parseInt(parts[0], 10);
			const del = parts[1] === '-' ? 0 : Number.parseInt(parts[1], 10);
			const targetPath = parts[parts.length - 1];
			numstatMap.set(targetPath, { additions: add, deletions: del });
		}
	}

	const deltaFiles: IForkDeltaFile[] = [];
	for (const line of nameStatusRaw.split('\n')) {
		if (!line) {
			continue;
		}
		const parts = line.split('\t');
		const rawStatus = parts[0];
		const statusCode = rawStatus.charAt(0);
		const filePath = statusCode === 'R' ? parts[2] : parts[1];
		const oldPath = statusCode === 'R' ? parts[1] : undefined;
		const stats = numstatMap.get(filePath) ?? { additions: 0, deletions: 0 };

		let modifiedHunkRanges: string[] = [];
		if (statusCode === 'M') {
			const unifiedZero = runGit(['diff', '-U0', upstreamSha, headSha, '--', filePath]);
			modifiedHunkRanges = unifiedZero
				.split('\n')
				.filter(l => l.startsWith('@@ '))
				.map(l => {
					const m = /^@@\s+([^\s]+)\s+([^\s]+)\s+@@/.exec(l);
					return m ? `${m[1]} -> ${m[2]}` : l;
				});
		}

		let risk: 'none' | 'low' | 'medium' | 'high' = 'none';
		if (statusCode === 'A') {
			risk = 'none';
		} else if (filePath === 'product.json') {
			risk = 'medium';
		} else if (filePath.startsWith('src/vs/') && (stats.additions + stats.deletions > 30 || modifiedHunkRanges.length > 3)) {
			risk = 'high';
		} else if (filePath.startsWith('src/vs/') || filePath.startsWith('extensions/')) {
			risk = 'medium';
		} else {
			risk = 'low';
		}

		deltaFiles.push({
			status: rawStatus,
			path: filePath,
			oldPath,
			additions: stats.additions,
			deletions: stats.deletions,
			featureGroup: classifyFeatureGroup(filePath),
			layer: classifyLayer(filePath),
			upstreamConflictRisk: risk,
			modifiedHunkRanges,
		});
	}

	const forkCommitsRaw = runGit([
		'log',
		'--oneline',
		`${mergeBaseSha}..${headSha}`,
	]);

	const byStatus: Record<string, number> = {};
	const byFeatureGroup: Record<string, { files: number; additions: number; deletions: number; paths: string[] }> = {};
	const byLayer: Record<string, { files: number; additions: number; deletions: number }> = {};

	let totalAdditions = 0;
	let totalDeletions = 0;

	for (const df of deltaFiles) {
		const s = df.status.charAt(0);
		byStatus[s] = (byStatus[s] ?? 0) + 1;
		totalAdditions += df.additions;
		totalDeletions += df.deletions;

		const fg = byFeatureGroup[df.featureGroup] ?? { files: 0, additions: 0, deletions: 0, paths: [] };
		fg.files += 1;
		fg.additions += df.additions;
		fg.deletions += df.deletions;
		fg.paths.push(`${df.status} ${df.path} (+${df.additions}/-${df.deletions})`);
		byFeatureGroup[df.featureGroup] = fg;

		const ly = byLayer[df.layer] ?? { files: 0, additions: 0, deletions: 0 };
		ly.files += 1;
		ly.additions += df.additions;
		ly.deletions += df.deletions;
		byLayer[df.layer] = ly;
	}

	const forkDeltaReport = {
		timestamp: new Date().toISOString(),
		upstreamTag: '1.150.0',
		upstreamCommit: upstreamSha,
		vespraMainCommit: headSha,
		mergeBaseCommit: mergeBaseSha,
		mergeBaseSubject,
		upstreamIsDirectAncestor: mergeBaseSha === upstreamSha,
		squashMergeGovernanceNote: mergeBaseSha !== upstreamSha
			? 'PR #23 (b55c4378fcc) squash-merged upstream 1.150.0 onto main instead of recording a two-parent merge commit with c1c08d4bc39acf595a956a93846b9cd257d466af. Before merging 1.151.0+, run git merge -s ours refs/tags/1.150.0 to advance the merge-base and avoid false 3-way conflicts.'
			: 'clean two-parent merge history',
		summary: {
			totalChangedFiles: deltaFiles.length,
			byStatus,
			totalAdditions,
			totalDeletions,
		},
		byFeatureGroup,
		byLayer,
		forkCommitsSinceMergeBase: forkCommitsRaw ? forkCommitsRaw.split('\n') : [],
		files: deltaFiles,
	};

	fs.writeFileSync(path.join(prescanDir, 'vespra-fork-delta.json'), JSON.stringify(forkDeltaReport, null, 2));

	console.log(JSON.stringify({
		prescanTotalFiles: prescanReport.totalSourceFilesScanned,
		vsLayers: prescanReport.vsLayers,
		packages: prescanReport.packageCount,
		proposedApis: prescanReport.proposedApiCount,
		endpointHits: telemetryAudit.totalNonTestEndpointHits,
		nonPermissivePackages: telemetryAudit.nonPermissiveLicensePackageCount,
		forkDeltaFiles: forkDeltaReport.summary.totalChangedFiles,
		forkDeltaByStatus: byStatus,
		forkDeltaLines: `+${totalAdditions}/-${totalDeletions}`,
		upstreamIsDirectAncestor: forkDeltaReport.upstreamIsDirectAncestor,
		mergeBaseSubject,
	}, null, 2));
}

main();
