/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'node:fs';
import * as path from 'node:path';

interface ICodegraph {
	readonly summary: Record<string, unknown>;
	readonly anomalies: ReadonlyArray<Record<string, unknown>>;
	readonly services: ReadonlyArray<{
		readonly serviceId: string;
		readonly decoratorName: string;
		readonly interfaceName: string;
		readonly file: string;
		readonly line: number;
		readonly layer: string;
		readonly partition: string;
	}>;
	readonly singletons: ReadonlyArray<{
		readonly decoratorName: string;
		readonly implClass: string;
		readonly instantiationType: string;
		readonly registrationKind: string;
		readonly file: string;
		readonly line: number;
		readonly layer: string;
		readonly partition: string;
	}>;
	readonly classInjections: ReadonlyArray<{
		readonly className: string;
		readonly file: string;
		readonly line: number;
		readonly layer: string;
		readonly subLayer: string;
		readonly partition: string;
		readonly isTest: boolean;
		readonly injectedServices: readonly string[];
	}>;
	readonly actions: ReadonlyArray<{
		readonly actionClass: string;
		readonly actionId: string | null;
		readonly title: string | null;
		readonly file: string;
		readonly line: number;
		readonly subLayer: string;
	}>;
	readonly workbenchContribs: ReadonlyArray<{
		readonly id: string | null;
		readonly className: string;
		readonly phase: string;
		readonly kind: string;
		readonly file: string;
		readonly line: number;
		readonly subLayer: string;
	}>;
	readonly commands: ReadonlyArray<{
		readonly commandId: string;
		readonly file: string;
		readonly line: number;
	}>;
	readonly configs: ReadonlyArray<{
		readonly configId: string | null;
		readonly settingKeys: readonly string[];
		readonly file: string;
		readonly line: number;
	}>;
	readonly modules: ReadonlyArray<{
		readonly path: string;
		readonly layer: string;
		readonly subLayer: string;
		readonly partition: string;
		readonly isTest: boolean;
		readonly loc: number;
		readonly imports: readonly string[];
		readonly externalImports: readonly string[];
		readonly vespraStatus: 'upstream' | 'modified' | 'added';
		readonly vespraFeatureGroup: string | null;
	}>;
}

const repoRoot = process.cwd();
const graphPath = path.join(repoRoot, '.reveng-dumps', 'static', 'vespra-codegraph.json');
const ipcPath = path.join(repoRoot, '.reveng-dumps', 'static', 'electron-ipc-triage.json');

function loadGraph(): ICodegraph {
	if (!fs.existsSync(graphPath)) {
		throw new Error(`Missing codegraph at ${graphPath}. Run: node --experimental-strip-types scripts/reveng/extract-codegraph.mts`);
	}
	return JSON.parse(fs.readFileSync(graphPath, 'utf8')) as ICodegraph;
}

function computeTransitiveImporters(modules: ICodegraph['modules'], seedFiles: ReadonlySet<string>): Set<string> {
	const reverseMap = new Map<string, string[]>();
	for (const m of modules) {
		if (m.isTest) {
			continue;
		}
		for (const imp of m.imports) {
			const arr = reverseMap.get(imp) ?? [];
			arr.push(m.path);
			reverseMap.set(imp, arr);
		}
	}
	const visited = new Set<string>(seedFiles);
	const queue = Array.from(seedFiles);
	while (queue.length > 0) {
		const cur = queue.shift()!;
		for (const importer of reverseMap.get(cur) ?? []) {
			if (!visited.has(importer)) {
				visited.add(importer);
				queue.push(importer);
			}
		}
	}
	for (const s of seedFiles) {
		visited.delete(s);
	}
	return visited;
}

function printUsage(): void {
	console.log([
		'Usage: node --experimental-strip-types scripts/reveng/query-codegraph.mts <command> [target] [--include-tests]',
		'',
		'Commands:',
		'  summary                      Print repository codegraph & DI summary metrics',
		'  service <nameOrId>           Inspect DI service interface, bindings, dependencies, and Reverse-DI dependents',
		'  dependents <serviceOrPath>   Compute direct & transitive blast radius (Reverse-DI + module importers)',
		'  callers <pathSubstring>      List modules importing matching module(s) + transitive importer count',
		'  callees <pathSubstring>      List modules imported by matching module(s)',
		'  slice <query>                Extract feature/subsystem slice (e.g. vespra, projects, contrib/sessions, platform/agentHost)',
		'  top-services [limit]         Rank top DI services by non-test Reverse-DI dependent class count',
		'  ipc [filter]                 Query Electron IPC, ProxyChannel, ExtHost RPC, and AHP protocol channels',
		'  violations                   List vertical/horizontal layer exceptions and ESLint-tracked boundary anomalies',
	].join('\n'));
}

function main(): void {
	const rawArgs = process.argv.slice(2);
	const includeTests = rawArgs.includes('--include-tests');
	const positional = rawArgs.filter(a => !a.startsWith('--'));
	const cmd = positional[0];
	const target = positional[1] ?? '';

	if (!cmd || cmd === 'help') {
		printUsage();
		return;
	}

	if (cmd === 'ipc') {
		if (!fs.existsSync(ipcPath)) {
			throw new Error(`Missing IPC triage at ${ipcPath}. Run extract-codegraph.mts first.`);
		}
		const ipc = JSON.parse(fs.readFileSync(ipcPath, 'utf8')) as Record<string, unknown>;
		if (!target) {
			console.log(JSON.stringify({
				countsByKind: ipc.countsByKind,
				totalEntries: ipc.totalEntries,
				contextBridges: ipc.contextBridges,
			}, null, 2));
			return;
		}
		const q = target.toLowerCase();
		const keys = [
			'contextBridges',
			'electronIpcChannels',
			'ipcChannelRegistrations',
			'ipcChannelClients',
			'proxyChannels',
			'extHostRpcActors',
			'agentHostProtocolConstants',
		];
		const matches: unknown[] = [];
		for (const k of keys) {
			const arr = (ipc[k] as Array<Record<string, unknown>> | undefined) ?? [];
			for (const item of arr) {
				if (JSON.stringify(item).toLowerCase().includes(q)) {
					matches.push(item);
				}
			}
		}
		console.log(JSON.stringify({ query: target, matchCount: matches.length, matches: matches.slice(0, 80) }, null, 2));
		return;
	}

	const graph = loadGraph();

	switch (cmd) {
		case 'summary': {
			console.log(JSON.stringify(graph.summary, null, 2));
			break;
		}
		case 'violations': {
			console.log(JSON.stringify({
				count: graph.anomalies.length,
				anomalies: graph.anomalies,
			}, null, 2));
			break;
		}
		case 'top-services': {
			const limit = target ? Number.parseInt(target, 10) : 50;
			const counts = new Map<string, number>();
			for (const ci of graph.classInjections) {
				if (!includeTests && ci.isTest) {
					continue;
				}
				for (const s of ci.injectedServices) {
					counts.set(s, (counts.get(s) ?? 0) + 1);
				}
			}
			const ranked = graph.services
				.map(s => ({
					decoratorName: s.decoratorName,
					serviceId: s.serviceId,
					layer: s.layer,
					partition: s.partition,
					interfaceLocation: `${s.file}:${s.line}`,
					dependentClasses: counts.get(s.decoratorName) ?? 0,
					implementations: graph.singletons
						.filter(b => b.decoratorName === s.decoratorName)
						.map(b => `${b.implClass} (${b.partition}, ${b.file}:${b.line})`),
				}))
				.sort((a, b) => b.dependentClasses - a.dependentClasses)
				.slice(0, limit);
			console.log(JSON.stringify({ limit, ranked }, null, 2));
			break;
		}
		case 'service': {
			const q = target.toLowerCase();
			const matchedServices = graph.services.filter(
				s => s.decoratorName.toLowerCase() === q ||
					s.serviceId.toLowerCase() === q ||
					s.decoratorName.toLowerCase().includes(q) ||
					s.serviceId.toLowerCase().includes(q)
			);
			const results = matchedServices.map(svc => {
				const bindings = graph.singletons.filter(b => b.decoratorName === svc.decoratorName);
				const implDetails = bindings.map(b => {
					const ctorDeps = graph.classInjections.find(
						ci => !ci.isTest && (ci.className === b.implClass || (ci.file === b.file && b.implClass.includes(ci.className)))
					);
					return {
						...b,
						constructorInjectedServices: ctorDeps?.injectedServices ?? [],
					};
				});
				const dependents = graph.classInjections.filter(
					ci => (includeTests || !ci.isTest) && ci.injectedServices.includes(svc.decoratorName)
				);
				const bySubLayer: Record<string, number> = {};
				for (const d of dependents) {
					bySubLayer[d.subLayer] = (bySubLayer[d.subLayer] ?? 0) + 1;
				}
				return {
					declaration: svc,
					implementations: implDetails,
					reverseDiDependentCount: dependents.length,
					dependentsBySubLayer: bySubLayer,
					sampleDependents: dependents.slice(0, 30).map(d => ({
						className: d.className,
						location: `${d.file}:${d.line}`,
						subLayer: d.subLayer,
					})),
				};
			});
			console.log(JSON.stringify({ query: target, matchedCount: results.length, results }, null, 2));
			break;
		}
		case 'dependents': {
			const q = target.toLowerCase();
			const svc = graph.services.find(
				s => s.decoratorName.toLowerCase() === q || s.serviceId.toLowerCase() === q
			);
			const seedFiles = new Set<string>();
			let directReverseDi: Array<{ className: string; file: string; line: number; subLayer: string }> = [];
			if (svc) {
				seedFiles.add(svc.file);
				for (const b of graph.singletons.filter(x => x.decoratorName === svc.decoratorName)) {
					seedFiles.add(b.file);
				}
				directReverseDi = graph.classInjections
					.filter(ci => (includeTests || !ci.isTest) && ci.injectedServices.includes(svc.decoratorName))
					.map(ci => {
						seedFiles.add(ci.file);
						return { className: ci.className, file: ci.file, line: ci.line, subLayer: ci.subLayer };
					});
			} else {
				for (const m of graph.modules) {
					if ((includeTests || !m.isTest) && m.path.toLowerCase().includes(q)) {
						seedFiles.add(m.path);
					}
				}
			}
			const transitiveFiles = computeTransitiveImporters(graph.modules, seedFiles);
			const blastByLayer: Record<string, number> = {};
			for (const f of transitiveFiles) {
				const mod = graph.modules.find(x => x.path === f);
				const key = mod?.subLayer ?? 'unknown';
				blastByLayer[key] = (blastByLayer[key] ?? 0) + 1;
			}
			console.log(JSON.stringify({
				target,
				resolvedService: svc?.decoratorName ?? null,
				seedFilesCount: seedFiles.size,
				seedFiles: Array.from(seedFiles),
				directReverseDiClassesCount: directReverseDi.length,
				directReverseDiClasses: directReverseDi.slice(0, 40),
				transitiveModuleBlastRadiusCount: transitiveFiles.size,
				blastRadiusBySubLayer: blastByLayer,
				sampleTransitiveImporters: Array.from(transitiveFiles).slice(0, 40),
			}, null, 2));
			break;
		}
		case 'callers':
		case 'importers': {
			const q = target.toLowerCase();
			const matched = graph.modules.filter(m => (includeTests || !m.isTest) && m.path.toLowerCase().includes(q));
			const seedSet = new Set(matched.map(m => m.path));
			const directImporters = graph.modules
				.filter(m => (includeTests || !m.isTest) && !seedSet.has(m.path) && m.imports.some(i => seedSet.has(i)))
				.map(m => ({ path: m.path, subLayer: m.subLayer, partition: m.partition }));
			const transitive = computeTransitiveImporters(graph.modules, seedSet);
			console.log(JSON.stringify({
				query: target,
				matchedModules: Array.from(seedSet),
				directImportersCount: directImporters.length,
				transitiveImportersCount: transitive.size,
				directImporters: directImporters.slice(0, 60),
			}, null, 2));
			break;
		}
		case 'callees':
		case 'imports': {
			const q = target.toLowerCase();
			const matched = graph.modules.filter(m => (includeTests || !m.isTest) && m.path.toLowerCase().includes(q));
			const out = matched.map(m => ({
				path: m.path,
				layer: m.layer,
				partition: m.partition,
				loc: m.loc,
				vespraStatus: m.vespraStatus,
				importsCount: m.imports.length,
				imports: m.imports,
				externalImports: m.externalImports,
			}));
			console.log(JSON.stringify({ query: target, matchedCount: out.length, modules: out.slice(0, 30) }, null, 2));
			break;
		}
		case 'slice': {
			const q = target.toLowerCase();
			const sliceModules = graph.modules.filter(m => {
				if (!includeTests && m.isTest) {
					return false;
				}
				if (q === 'vespra') {
					return m.vespraStatus !== 'upstream';
				}
				return (
					m.path.toLowerCase().includes(q) ||
					m.subLayer.toLowerCase().includes(q) ||
					(m.vespraFeatureGroup?.toLowerCase().includes(q) ?? false)
				);
			});
			const sliceSet = new Set(sliceModules.map(m => m.path));
			const declaredServices = graph.services.filter(s => sliceSet.has(s.file));
			const declaredServiceNames = new Set(declaredServices.map(s => s.decoratorName));
			const externalImporters = graph.modules.filter(
				m => !m.isTest && !sliceSet.has(m.path) && m.imports.some(i => sliceSet.has(i))
			);
			const externalReverseDi = graph.classInjections.filter(
				ci => !ci.isTest && !sliceSet.has(ci.file) && ci.injectedServices.some(s => declaredServiceNames.has(s))
			);
			const sliceContribs = graph.workbenchContribs.filter(c => sliceSet.has(c.file));
			const sliceActions = graph.actions.filter(a => sliceSet.has(a.file));
			const sliceConfigs = graph.configs.filter(c => sliceSet.has(c.file));

			console.log(JSON.stringify({
				sliceQuery: target,
				moduleCount: sliceModules.length,
				totalLoc: sliceModules.reduce((acc, m) => acc + m.loc, 0),
				vespraAddedCount: sliceModules.filter(m => m.vespraStatus === 'added').length,
				vespraModifiedCount: sliceModules.filter(m => m.vespraStatus === 'modified').length,
				declaredServices: declaredServices.map(s => `${s.decoratorName} ('${s.serviceId}') at ${s.file}:${s.line}`),
				workbenchAndEditorContribsCount: sliceContribs.length,
				workbenchAndEditorContribs: sliceContribs,
				actionsCount: sliceActions.length,
				actions: sliceActions.slice(0, 30),
				configRegistrations: sliceConfigs,
				deconstructionSeam: {
					externalImporterModulesCount: externalImporters.length,
					externalImporterModules: externalImporters.map(m => m.path),
					externalReverseDiConsumersCount: externalReverseDi.length,
					externalReverseDiConsumers: externalReverseDi.map(c => `${c.className} (${c.file}:${c.line})`),
				},
				files: sliceModules.map(m => ({
					path: m.path,
					loc: m.loc,
					vespraStatus: m.vespraStatus,
					featureGroup: m.vespraFeatureGroup,
				})),
			}, null, 2));
			break;
		}
		default: {
			console.error(`Unknown command: ${cmd}`);
			printUsage();
			process.exitCode = 1;
			break;
		}
	}
}

main();
