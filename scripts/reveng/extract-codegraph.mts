/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';

interface IModuleNode {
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
}

interface IServiceDeclaration {
	readonly serviceId: string;
	readonly decoratorName: string;
	readonly interfaceName: string;
	readonly file: string;
	readonly line: number;
	readonly layer: string;
	readonly partition: string;
}

interface ISingletonBinding {
	readonly decoratorName: string;
	readonly implClass: string;
	readonly instantiationType: string;
	readonly registrationKind: 'registerSingleton' | 'ServiceCollection.set' | 'ProxyChannel.toService';
	readonly file: string;
	readonly line: number;
	readonly layer: string;
	readonly partition: string;
}

interface IClassInjection {
	readonly className: string;
	readonly file: string;
	readonly line: number;
	readonly layer: string;
	readonly subLayer: string;
	readonly partition: string;
	readonly isTest: boolean;
	readonly injectedServices: readonly string[];
}

interface IActionRegistration {
	readonly actionClass: string;
	readonly actionId: string | null;
	readonly title: string | null;
	readonly category: string | null;
	readonly f1: boolean | null;
	readonly file: string;
	readonly line: number;
	readonly layer: string;
	readonly subLayer: string;
}

interface IWorkbenchContributionRegistration {
	readonly id: string | null;
	readonly className: string;
	readonly phase: string;
	readonly kind: 'registerWorkbenchContribution2' | 'registerWorkbenchContribution' | 'registerEditorContribution';
	readonly file: string;
	readonly line: number;
	readonly subLayer: string;
}

interface ICommandRegistration {
	readonly commandId: string;
	readonly source: string;
	readonly file: string;
	readonly line: number;
	readonly layer: string;
}

interface IMenuRegistration {
	readonly menuId: string;
	readonly commandId: string | null;
	readonly file: string;
	readonly line: number;
	readonly layer: string;
}

interface IConfigRegistration {
	readonly configId: string | null;
	readonly settingKeys: readonly string[];
	readonly file: string;
	readonly line: number;
	readonly layer: string;
}

interface IStorageCallSite {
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

interface IIpcChannelEntry {
	readonly channel: string;
	readonly kind: 'electron-ipc' | 'ipc-channel-register' | 'ipc-channel-get' | 'proxy-channel' | 'context-bridge' | 'exthost-rpc' | 'ahp-protocol';
	readonly apiCall: string;
	readonly file: string;
	readonly line: number;
	readonly processOrPartition: string;
	readonly methods?: readonly string[];
}

interface ILayerEdgeAnomaly {
	readonly fromFile: string;
	readonly fromLayer: string;
	readonly fromPartition: string;
	readonly toFile: string;
	readonly toLayer: string;
	readonly toPartition: string;
	readonly kind: 'vertical-upward' | 'horizontal-cross-env' | 'cross-contrib' | 'chat-to-sessions';
	readonly allowlistedInEslint: boolean;
	readonly note: string;
}

const repoRoot = process.cwd();
const staticOutDir = path.join(repoRoot, '.reveng-dumps', 'static');
const dbOutDir = path.join(repoRoot, '.reveng-dumps', 'db');
fs.mkdirSync(staticOutDir, { recursive: true });
fs.mkdirSync(dbOutDir, { recursive: true });

const LAYER_ORDER: Record<string, number> = {
	base: 0,
	platform: 1,
	editor: 2,
	workbench: 3,
	sessions: 4,
	code: 4,
	server: 4,
};

const ALLOWED_PARTITION_IMPORTS: Record<string, ReadonlySet<string>> = {
	'common': new Set(['common']),
	'worker': new Set(['common', 'worker']),
	'browser': new Set(['common', 'browser']),
	'node': new Set(['common', 'node']),
	'electron-browser': new Set(['common', 'browser', 'electron-browser']),
	'electron-utility': new Set(['common', 'node', 'electron-utility']),
	'electron-main': new Set(['common', 'node', 'electron-utility', 'electron-main']),
};

function walkTsFiles(dir: string, acc: string[] = []): string[] {
	if (!fs.existsSync(dir)) {
		return acc;
	}
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
			continue;
		}
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			walkTsFiles(full, acc);
		} else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
			acc.push(path.relative(repoRoot, full).replaceAll('\\', '/'));
		}
	}
	return acc;
}

function parseLayerAndPartition(relPath: string): {
	layer: string;
	subLayer: string;
	partition: string;
	isTest: boolean;
} {
	const parts = relPath.split('/');
	const isTest = parts.includes('test') || parts.includes('fixtures') || relPath.endsWith('.test.ts');
	let layer = 'root';
	let subLayer = 'root';
	if (parts[0] === 'src' && parts[1] === 'vs' && parts.length >= 3) {
		layer = parts[2];
		if (layer === 'platform' && parts[3]) {
			subLayer = `platform/${parts[3]}`;
		} else if (layer === 'workbench' && (parts[3] === 'contrib' || parts[3] === 'services') && parts[4]) {
			subLayer = `workbench/${parts[3]}/${parts[4]}`;
		} else if (layer === 'sessions' && parts[3] === 'contrib' && parts[4]) {
			subLayer = parts[4] === 'providers' && parts[5]
				? `sessions/contrib/providers/${parts[5]}`
				: `sessions/contrib/${parts[4]}`;
		} else if (layer === 'base' && parts[3] === 'parts' && parts[4]) {
			subLayer = `base/parts/${parts[4]}`;
		} else {
			subLayer = layer;
		}
	}

	const knownPartitions = new Set([
		'common',
		'browser',
		'worker',
		'node',
		'electron-browser',
		'electron-utility',
		'electron-main',
	]);
	let partition = 'entry';
	for (const p of parts) {
		if (knownPartitions.has(p)) {
			partition = p;
			break;
		}
	}
	return { layer, subLayer, partition, isTest };
}

function resolveRelativeTsImport(fromFile: string, specifier: string, existingSet: ReadonlySet<string>): string | null {
	if (!specifier.startsWith('.')) {
		return null;
	}
	const fromDir = path.posix.dirname(fromFile);
	const joined = path.posix.normalize(path.posix.join(fromDir, specifier));
	const candidates: string[] = [];
	if (joined.endsWith('.js')) {
		candidates.push(`${joined.slice(0, -3)}.ts`);
	} else if (joined.endsWith('.ts')) {
		candidates.push(joined);
	} else {
		candidates.push(`${joined}.ts`, `${joined}/index.ts`);
	}
	for (const c of candidates) {
		if (existingSet.has(c)) {
			return c;
		}
	}
	return null;
}

function getLine(sf: ts.SourceFile, pos: number): number {
	return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function extractStringOrTemplateLiteral(node: ts.Expression | undefined, constMap?: ReadonlyMap<string, string>): { text: string; isLiteral: boolean } | null {
	if (!node) {
		return null;
	}
	if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
		return { text: node.text, isLiteral: true };
	}
	if (ts.isIdentifier(node) && constMap?.has(node.text)) {
		return { text: constMap.get(node.text)!, isLiteral: true };
	}
	return { text: node.getText().slice(0, 120), isLiteral: false };
}

function extractObjectPropertyString(obj: ts.ObjectLiteralExpression, propName: string): string | null {
	for (const prop of obj.properties) {
		if (ts.isPropertyAssignment(prop)) {
			const name = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : '';
			if (name === propName) {
				if (ts.isStringLiteral(prop.initializer) || ts.isNoSubstitutionTemplateLiteral(prop.initializer)) {
					return prop.initializer.text;
				}
				if (ts.isCallExpression(prop.initializer) && prop.initializer.arguments.length >= 2) {
					const secondArg = prop.initializer.arguments[1];
					if (ts.isStringLiteral(secondArg) || ts.isNoSubstitutionTemplateLiteral(secondArg)) {
						return secondArg.text;
					}
				}
				return prop.initializer.getText().slice(0, 100);
			}
		}
	}
	return null;
}

function extractObjectPropertyBoolean(obj: ts.ObjectLiteralExpression, propName: string): boolean | null {
	for (const prop of obj.properties) {
		if (ts.isPropertyAssignment(prop)) {
			const name = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : '';
			if (name === propName) {
				if (prop.initializer.kind === ts.SyntaxKind.TrueKeyword) {
					return true;
				}
				if (prop.initializer.kind === ts.SyntaxKind.FalseKeyword) {
					return false;
				}
			}
		}
	}
	return null;
}

function main(): void {
	const startedAt = Date.now();

	// Load Vespra fork delta if present for vespraStatus tagging
	const forkDeltaPath = path.join(repoRoot, '.reveng-dumps', 'prescan', 'vespra-fork-delta.json');
	const vespraFileMap = new Map<string, { status: 'modified' | 'added'; featureGroup: string }>();
	if (fs.existsSync(forkDeltaPath)) {
		const rawDelta = JSON.parse(fs.readFileSync(forkDeltaPath, 'utf8')) as {
			files: Array<{ status: string; path: string; featureGroup: string }>;
		};
		for (const f of rawDelta.files) {
			const code = f.status.charAt(0);
			if (code === 'A' || code === 'M' || code === 'R') {
				vespraFileMap.set(f.path, {
					status: code === 'A' ? 'added' : 'modified',
					featureGroup: f.featureGroup,
				});
			}
		}
	}

	const srcFiles = walkTsFiles(path.join(repoRoot, 'src')).sort();
	const srcFileSet = new Set(srcFiles);

	const modules: IModuleNode[] = [];
	const reverseImporters = new Map<string, string[]>();
	const services: IServiceDeclaration[] = [];
	const singletons: ISingletonBinding[] = [];
	const classInjections: IClassInjection[] = [];
	const actions: IActionRegistration[] = [];
	const workbenchContribs: IWorkbenchContributionRegistration[] = [];
	const commands: ICommandRegistration[] = [];
	const menus: IMenuRegistration[] = [];
	const configs: IConfigRegistration[] = [];
	const storageCalls: IStorageCallSite[] = [];
	const ipcEntries: IIpcChannelEntry[] = [];

	// Action classes metadata found in class declarations (super({ id, title, ... }))
	const actionClassMeta = new Map<string, { id: string | null; title: string | null; category: string | null; f1: boolean | null }>();

	for (const relFile of srcFiles) {
		const absPath = path.join(repoRoot, relFile);
		const content = fs.readFileSync(absPath, 'utf8');
		const loc = content.split('\n').length;
		const meta = parseLayerAndPartition(relFile);
		const vespraInfo = vespraFileMap.get(relFile);

		const sf = ts.createSourceFile(relFile, content, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);

		const resolvedImports: string[] = [];
		const externalImports: string[] = [];
		const localStringConsts = new Map<string, string>();
		const interfaceMethodsInFile = new Map<string, string[]>();

		// Collect top-level string constants & protocol interfaces (for extHost.protocol.ts and storage keys)
		for (const stmt of sf.statements) {
			if (ts.isVariableStatement(stmt)) {
				for (const decl of stmt.declarationList.declarations) {
					if (ts.isIdentifier(decl.name) && decl.initializer) {
						if (ts.isStringLiteral(decl.initializer) || ts.isNoSubstitutionTemplateLiteral(decl.initializer)) {
							localStringConsts.set(decl.name.text, decl.initializer.text);
						}
					}
				}
			} else if (ts.isInterfaceDeclaration(stmt)) {
				const dollarMethods: string[] = [];
				for (const member of stmt.members) {
					if ((ts.isMethodSignature(member) || ts.isPropertySignature(member)) && member.name) {
						const mName = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name) ? member.name.text : '';
						if (mName.startsWith('$') || relFile.includes('agentHost/common/state/protocol/')) {
							dollarMethods.push(mName);
						}
					}
				}
				if (dollarMethods.length > 0) {
					interfaceMethodsInFile.set(stmt.name.text, dollarMethods);
				}
			}
		}

		let currentClassName: string | null = null;

		const visit = (node: ts.Node): void => {
			// 1. Static & dynamic imports/exports
			if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
				const spec = node.moduleSpecifier.text;
				const resolved = resolveRelativeTsImport(relFile, spec, srcFileSet);
				if (resolved) {
					resolvedImports.push(resolved);
				} else if (!spec.startsWith('.') && !spec.endsWith('.css')) {
					externalImports.push(spec);
				}
			} else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
				const spec = node.moduleSpecifier.text;
				const resolved = resolveRelativeTsImport(relFile, spec, srcFileSet);
				if (resolved) {
					resolvedImports.push(resolved);
				}
			}

			// 2. Class declarations: constructor @IService injections + Action2 super({ id }) metadata
			if (ts.isClassDeclaration(node)) {
				const prevClass = currentClassName;
				const clsName = node.name?.text ?? '<anonymous>';
				currentClassName = clsName;

				// Check Action2 super({ id, title, category, f1 })
				for (const member of node.members) {
					if (ts.isConstructorDeclaration(member)) {
						const injected: string[] = [];
						for (const param of member.parameters) {
							const modifiers = ts.canHaveDecorators(param) ? ts.getDecorators(param) : undefined;
							if (modifiers) {
								for (const dec of modifiers) {
									const expr = dec.expression;
									if (ts.isIdentifier(expr) && expr.text.startsWith('I')) {
										injected.push(expr.text);
									} else if (ts.isPropertyAccessExpression(expr) && expr.name.text.startsWith('I')) {
										injected.push(expr.name.text);
									}
								}
							}
						}
						if (injected.length > 0) {
							classInjections.push({
								className: clsName,
								file: relFile,
								line: getLine(sf, member.getStart(sf)),
								layer: meta.layer,
								subLayer: meta.subLayer,
								partition: meta.partition,
								isTest: meta.isTest,
								injectedServices: injected,
							});
						}

						if (member.body) {
							for (const st of member.body.statements) {
								if (
									ts.isExpressionStatement(st) &&
									ts.isCallExpression(st.expression) &&
									st.expression.expression.kind === ts.SyntaxKind.SuperKeyword &&
									st.expression.arguments.length >= 1 &&
									ts.isObjectLiteralExpression(st.expression.arguments[0])
								) {
									const obj = st.expression.arguments[0];
									const id = extractObjectPropertyString(obj, 'id');
									if (id) {
										actionClassMeta.set(`${relFile}::${clsName}`, {
											id,
											title: extractObjectPropertyString(obj, 'title'),
											category: extractObjectPropertyString(obj, 'category'),
											f1: extractObjectPropertyBoolean(obj, 'f1'),
										});
									}
								}
							}
						}
					}
				}

				ts.forEachChild(node, visit);
				currentClassName = prevClass;
				return;
			}

			// 3. Variable declaration: const IFooService = createDecorator<IFooService>('fooService') or createProxyIdentifier
			if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
				const call = node.initializer;
				const calleeText = ts.isIdentifier(call.expression)
					? call.expression.text
					: ts.isPropertyAccessExpression(call.expression)
						? call.expression.name.text
						: '';

				if ((calleeText === 'createDecorator' || calleeText === 'refineServiceDecorator') && call.arguments.length >= 1) {
					const argIdx = calleeText === 'refineServiceDecorator' ? 1 : 0;
					const idLit = extractStringOrTemplateLiteral(call.arguments[argIdx], localStringConsts);
					const typeArg = call.typeArguments?.[0]?.getText(sf) ?? node.name.text;
					if (idLit && !meta.isTest) {
						services.push({
							serviceId: idLit.text,
							decoratorName: node.name.text,
							interfaceName: typeArg,
							file: relFile,
							line: getLine(sf, node.getStart(sf)),
							layer: meta.layer,
							partition: meta.partition,
						});
					}
				} else if (calleeText === 'createProxyIdentifier' && call.arguments.length >= 1) {
					const proxyLit = extractStringOrTemplateLiteral(call.arguments[0], localStringConsts);
					const typeArg = call.typeArguments?.[0]?.getText(sf) ?? '';
					if (proxyLit) {
						ipcEntries.push({
							channel: proxyLit.text,
							kind: 'exthost-rpc',
							apiCall: `createProxyIdentifier<${typeArg}>`,
							file: relFile,
							line: getLine(sf, node.getStart(sf)),
							processOrPartition: meta.partition,
							methods: interfaceMethodsInFile.get(typeArg),
						});
					}
				}
			}

			// 4. Call expressions: registerSingleton, registerAction2, registerWorkbenchContribution2, Commands, Menus, Config, Storage, IPC
			if (ts.isCallExpression(node)) {
				const expr = node.expression;
				const fnName = ts.isIdentifier(expr)
					? expr.text
					: ts.isPropertyAccessExpression(expr)
						? expr.name.text
						: '';
				const receiverName = ts.isPropertyAccessExpression(expr) ? expr.expression.getText(sf) : '';

				// 4a. DI bindings
				if (fnName === 'registerSingleton' && node.arguments.length >= 2 && !meta.isTest) {
					const decName = node.arguments[0].getText(sf);
					const implArg = node.arguments[1];
					let implClass = implArg.getText(sf);
					let instType = node.arguments[2]?.getText(sf) ?? 'Legacy';
					if (ts.isNewExpression(implArg) && implArg.expression.getText(sf) === 'SyncDescriptor' && implArg.arguments?.[0]) {
						implClass = implArg.arguments[0].getText(sf);
						instType = 'SyncDescriptor';
					}
					singletons.push({
						decoratorName: decName,
						implClass,
						instantiationType: instType,
						registrationKind: 'registerSingleton',
						file: relFile,
						line: getLine(sf, node.getStart(sf)),
						layer: meta.layer,
						partition: meta.partition,
					});
				} else if (fnName === 'set' && node.arguments.length === 2 && !meta.isTest) {
					const firstTxt = node.arguments[0].getText(sf);
					const secondArg = node.arguments[1];
					if (/^I[A-Z]\w*Service$/.test(firstTxt)) {
						let implClass = secondArg.getText(sf).slice(0, 80);
						let regKind: 'ServiceCollection.set' | 'ProxyChannel.toService' = 'ServiceCollection.set';
						if (ts.isNewExpression(secondArg) && secondArg.arguments?.[0]) {
							implClass = `${secondArg.expression.getText(sf)}(${secondArg.arguments[0].getText(sf)})`;
						} else if (implClass.includes('ProxyChannel.toService')) {
							regKind = 'ProxyChannel.toService';
						}
						singletons.push({
							decoratorName: firstTxt,
							implClass,
							instantiationType: 'ExplicitServiceCollection',
							registrationKind: regKind,
							file: relFile,
							line: getLine(sf, node.getStart(sf)),
							layer: meta.layer,
							partition: meta.partition,
						});
					}
				}

				// 4b. Actions, Workbench Contributions, Commands, Menus, Configuration
				if (fnName === 'registerAction2' && node.arguments.length >= 1 && !meta.isTest) {
					const actArg = node.arguments[0];
					const actName = ts.isIdentifier(actArg) ? actArg.text : '<inline-Action2>';
					const known = actionClassMeta.get(`${relFile}::${actName}`);
					actions.push({
						actionClass: actName,
						actionId: known?.id ?? null,
						title: known?.title ?? null,
						category: known?.category ?? null,
						f1: known?.f1 ?? null,
						file: relFile,
						line: getLine(sf, node.getStart(sf)),
						layer: meta.layer,
						subLayer: meta.subLayer,
					});
				} else if (fnName === 'registerWorkbenchContribution2' && node.arguments.length >= 3 && !meta.isTest) {
					const idLit = extractStringOrTemplateLiteral(node.arguments[0], localStringConsts);
					workbenchContribs.push({
						id: idLit?.text ?? null,
						className: node.arguments[1].getText(sf),
						phase: node.arguments[2].getText(sf),
						kind: 'registerWorkbenchContribution2',
						file: relFile,
						line: getLine(sf, node.getStart(sf)),
						subLayer: meta.subLayer,
					});
				} else if (fnName === 'registerWorkbenchContribution' && node.arguments.length >= 2 && !meta.isTest) {
					workbenchContribs.push({
						id: null,
						className: node.arguments[0].getText(sf),
						phase: node.arguments[1].getText(sf),
						kind: 'registerWorkbenchContribution',
						file: relFile,
						line: getLine(sf, node.getStart(sf)),
						subLayer: meta.subLayer,
					});
				} else if (fnName === 'registerEditorContribution' && node.arguments.length >= 2 && !meta.isTest) {
					const idLit = extractStringOrTemplateLiteral(node.arguments[0], localStringConsts);
					workbenchContribs.push({
						id: idLit?.text ?? null,
						className: node.arguments[1].getText(sf),
						phase: node.arguments[2]?.getText(sf) ?? 'EditorDefault',
						kind: 'registerEditorContribution',
						file: relFile,
						line: getLine(sf, node.getStart(sf)),
						subLayer: meta.subLayer,
					});
				} else if ((fnName === 'registerCommand' || fnName === 'registerCommandAndKeybindingRule') && node.arguments.length >= 1 && !meta.isTest) {
					const first = node.arguments[0];
					let cmdId: string | null = null;
					if (ts.isObjectLiteralExpression(first)) {
						cmdId = extractObjectPropertyString(first, 'id');
					} else {
						cmdId = extractStringOrTemplateLiteral(first, localStringConsts)?.text ?? null;
					}
					if (cmdId) {
						commands.push({
							commandId: cmdId,
							source: `${receiverName || 'global'}.${fnName}`,
							file: relFile,
							line: getLine(sf, node.getStart(sf)),
							layer: meta.layer,
						});
					}
				} else if (fnName === 'appendMenuItem' && node.arguments.length >= 2 && !meta.isTest) {
					const menuIdTxt = node.arguments[0].getText(sf);
					let cmdId: string | null = null;
					const second = node.arguments[1];
					if (ts.isObjectLiteralExpression(second)) {
						for (const p of second.properties) {
							if (ts.isPropertyAssignment(p) && p.name.getText(sf) === 'command' && ts.isObjectLiteralExpression(p.initializer)) {
								cmdId = extractObjectPropertyString(p.initializer, 'id');
							}
						}
					}
					menus.push({
						menuId: menuIdTxt,
						commandId: cmdId,
						file: relFile,
						line: getLine(sf, node.getStart(sf)),
						layer: meta.layer,
					});
				} else if (fnName === 'registerConfiguration' && node.arguments.length >= 1 && !meta.isTest) {
					const first = node.arguments[0];
					if (ts.isObjectLiteralExpression(first)) {
						const cfgId = extractObjectPropertyString(first, 'id');
						const settingKeys: string[] = [];
						for (const p of first.properties) {
							if (ts.isPropertyAssignment(p) && p.name.getText(sf) === 'properties' && ts.isObjectLiteralExpression(p.initializer)) {
								for (const sp of p.initializer.properties) {
									if (ts.isPropertyAssignment(sp)) {
										const k = ts.isStringLiteral(sp.name) || ts.isIdentifier(sp.name)
											? sp.name.text
											: sp.name.getText(sf);
										settingKeys.push(k);
									}
								}
							}
						}
						configs.push({
							configId: cfgId,
							settingKeys,
							file: relFile,
							line: getLine(sf, node.getStart(sf)),
							layer: meta.layer,
						});
					}
				}

				// 4c. IStorageService calls (store, get, getBoolean, getNumber, getObject)
				if (
					!meta.isTest &&
					(fnName === 'store' || fnName === 'get' || fnName === 'getBoolean' || fnName === 'getNumber' || fnName === 'getObject') &&
					receiverName.toLowerCase().includes('storage') &&
					node.arguments.length >= 2
				) {
					const keyInfo = extractStringOrTemplateLiteral(node.arguments[0], localStringConsts);
					if (keyInfo) {
						const scopeIdx = fnName === 'store' ? 2 : 1;
						const targetIdx = fnName === 'store' ? 3 : -1;
						const scopeTxt = node.arguments[scopeIdx]?.getText(sf) ?? null;
						const targetTxt = targetIdx >= 0 ? (node.arguments[targetIdx]?.getText(sf) ?? null) : null;
						if (scopeTxt?.includes('StorageScope')) {
							storageCalls.push({
								key: keyInfo.text,
								keyIsLiteral: keyInfo.isLiteral,
								method: fnName,
								scope: scopeTxt,
								target: targetTxt,
								ownerClass: currentClassName,
								file: relFile,
								line: getLine(sf, node.getStart(sf)),
								subLayer: meta.subLayer,
							});
						}
					}
				}

				// 4d. Electron IPC, ProxyChannel, preload contextBridge, and AHP RPC
				if (!meta.isTest) {
					if (
						(receiverName.includes('ipcMain') || receiverName.includes('ipcRenderer')) &&
						(fnName === 'on' || fnName === 'once' || fnName === 'handle' || fnName === 'send' || fnName === 'invoke') &&
						node.arguments.length >= 1
					) {
						const ch = extractStringOrTemplateLiteral(node.arguments[0], localStringConsts);
						if (ch && (ch.text.startsWith('vscode:') || ch.isLiteral)) {
							ipcEntries.push({
								channel: ch.text,
								kind: 'electron-ipc',
								apiCall: `${receiverName}.${fnName}`,
								file: relFile,
								line: getLine(sf, node.getStart(sf)),
								processOrPartition: meta.partition,
							});
						}
					} else if (fnName === 'registerChannel' && node.arguments.length >= 2) {
						const ch = extractStringOrTemplateLiteral(node.arguments[0], localStringConsts);
						if (ch) {
							ipcEntries.push({
								channel: ch.text,
								kind: 'ipc-channel-register',
								apiCall: `${receiverName}.registerChannel`,
								file: relFile,
								line: getLine(sf, node.getStart(sf)),
								processOrPartition: `${meta.layer}/${meta.partition}`,
							});
						}
					} else if (fnName === 'getChannel' && node.arguments.length >= 1) {
						const ch = extractStringOrTemplateLiteral(node.arguments[0], localStringConsts);
						if (ch) {
							ipcEntries.push({
								channel: ch.text,
								kind: 'ipc-channel-get',
								apiCall: `${receiverName}.getChannel`,
								file: relFile,
								line: getLine(sf, node.getStart(sf)),
								processOrPartition: `${meta.layer}/${meta.partition}`,
							});
						}
					} else if (receiverName === 'ProxyChannel' && (fnName === 'fromService' || fnName === 'toService')) {
						ipcEntries.push({
							channel: node.typeArguments?.[0]?.getText(sf) ?? node.arguments[0]?.getText(sf).slice(0, 80) ?? 'ProxyChannel',
							kind: 'proxy-channel',
							apiCall: `ProxyChannel.${fnName}`,
							file: relFile,
							line: getLine(sf, node.getStart(sf)),
							processOrPartition: `${meta.layer}/${meta.partition}`,
						});
					} else if (receiverName.includes('contextBridge') && fnName === 'exposeInMainWorld' && node.arguments.length >= 2) {
						const globalName = extractStringOrTemplateLiteral(node.arguments[0], localStringConsts);
						const exposedKeys: string[] = [];
						if (ts.isObjectLiteralExpression(node.arguments[1])) {
							for (const p of node.arguments[1].properties) {
								if (p.name) {
									exposedKeys.push(p.name.getText(sf));
								}
							}
						}
						ipcEntries.push({
							channel: globalName?.text ?? 'window.<unknown>',
							kind: 'context-bridge',
							apiCall: 'contextBridge.exposeInMainWorld',
							file: relFile,
							line: getLine(sf, node.getStart(sf)),
							processOrPartition: meta.partition,
							methods: exposedKeys,
						});
					}
				}
			}

			// 5. Agent Host Protocol (AHP) method string literals inside agentHost/common/state/protocol/
			if (
				!meta.isTest &&
				relFile.startsWith('src/vs/platform/agentHost/common/state/protocol/') &&
				ts.isVariableDeclaration(node) &&
				ts.isIdentifier(node.name) &&
				node.initializer &&
				ts.isStringLiteral(node.initializer)
			) {
				const val = node.initializer.text;
				if (val.includes('/') || val.includes('.') || node.name.text.includes('VERSION') || node.name.text.includes('METHOD') || node.name.text.includes('CHANNEL')) {
					ipcEntries.push({
						channel: `${node.name.text}=${val}`,
						kind: 'ahp-protocol',
						apiCall: 'AHP protocol constant',
						file: relFile,
						line: getLine(sf, node.getStart(sf)),
						processOrPartition: 'agentHost/common',
					});
				}
			}

			ts.forEachChild(node, visit);
		};

		ts.forEachChild(sf, visit);

		// Deduplicate imports per module
		const uniqueImports = Array.from(new Set(resolvedImports)).sort();
		const uniqueExternal = Array.from(new Set(externalImports)).sort();

		for (const target of uniqueImports) {
			const list = reverseImporters.get(target) ?? [];
			list.push(relFile);
			reverseImporters.set(target, list);
		}

		modules.push({
			path: relFile,
			layer: meta.layer,
			subLayer: meta.subLayer,
			partition: meta.partition,
			isTest: meta.isTest,
			loc,
			imports: uniqueImports,
			externalImports: uniqueExternal,
			vespraStatus: vespraInfo?.status ?? 'upstream',
			vespraFeatureGroup: vespraInfo?.featureGroup ?? null,
		});
	}

	// Compute layer matrix & anomalies across non-test modules
	const moduleByPath = new Map<string, IModuleNode>(modules.map(m => [m.path, m]));
	const verticalLayerEdges: Record<string, Record<string, number>> = {};
	const horizontalPartitionEdges: Record<string, Record<string, number>> = {};
	const anomalies: ILayerEdgeAnomaly[] = [];

	const eslintChatSessionsAllowlist = new Set([
		'src/vs/workbench/contrib/chat/browser/agentSessions/agentHost/agentHostCustomizationService.ts',
		'src/vs/workbench/contrib/chat/browser/chatTipCatalog.ts',
	]);

	for (const mod of modules) {
		if (mod.isTest) {
			continue;
		}
		for (const imp of mod.imports) {
			const target = moduleByPath.get(imp);
			if (!target || target.isTest) {
				continue;
			}
			const vFrom = mod.layer;
			const vTo = target.layer;
			verticalLayerEdges[vFrom] ??= {};
			verticalLayerEdges[vFrom][vTo] = (verticalLayerEdges[vFrom][vTo] ?? 0) + 1;

			const pFrom = mod.partition;
			const pTo = target.partition;
			horizontalPartitionEdges[pFrom] ??= {};
			horizontalPartitionEdges[pFrom][pTo] = (horizontalPartitionEdges[pFrom][pTo] ?? 0) + 1;

			// Check vertical upward import
			const fromRank = LAYER_ORDER[vFrom];
			const toRank = LAYER_ORDER[vTo];
			if (fromRank !== undefined && toRank !== undefined) {
				const isPeerTop = fromRank === 4 && toRank === 4 && vFrom !== vTo;
				if (toRank > fromRank || isPeerTop) {
					const isDiffWorkerException = mod.path === 'src/vs/platform/agentHost/node/diffWorkerMain.ts' && imp.startsWith('src/vs/editor/common/diff/');
					const isWorkbenchSessionsCoreException = mod.path === 'src/vs/workbench/workbench.common.main.ts' && imp === 'src/vs/sessions/sessions.core.main.ts';
					anomalies.push({
						fromFile: mod.path,
						fromLayer: vFrom,
						fromPartition: pFrom,
						toFile: imp,
						toLayer: vTo,
						toPartition: pTo,
						kind: 'vertical-upward',
						allowlistedInEslint: isDiffWorkerException || isWorkbenchSessionsCoreException,
						note: isDiffWorkerException
							? 'Explicitly allowlisted in eslint.config.js for Agent Host diffWorkerMain'
							: isWorkbenchSessionsCoreException
								? 'Explicitly allowlisted in eslint.config.js for workbench.common.main -> sessions.core.main'
								: 'Upward or peer top-level layer import',
					});
				}
			}

			// Check horizontal partition violation (when both are non-entry partitions)
			if (pFrom !== 'entry' && pTo !== 'entry') {
				const allowedSet = ALLOWED_PARTITION_IMPORTS[pFrom];
				if (allowedSet && !allowedSet.has(pTo)) {
					anomalies.push({
						fromFile: mod.path,
						fromLayer: vFrom,
						fromPartition: pFrom,
						toFile: imp,
						toLayer: vTo,
						toPartition: pTo,
						kind: 'horizontal-cross-env',
						allowlistedInEslint: false,
						note: `${pFrom} importing ${pTo}`,
					});
				}
			}

			// Check chat -> sessions boundary
			if (mod.subLayer === 'workbench/contrib/chat' && target.subLayer === 'workbench/contrib/sessions') {
				anomalies.push({
					fromFile: mod.path,
					fromLayer: vFrom,
					fromPartition: pFrom,
					toFile: imp,
					toLayer: vTo,
					toPartition: pTo,
					kind: 'chat-to-sessions',
					allowlistedInEslint: eslintChatSessionsAllowlist.has(mod.path),
					note: 'contrib/chat importing contrib/sessions (tracked under issue #346756 in eslint.config.js)',
				});
			}
		}
	}

	// Build Reverse-DI summary index (decoratorName -> count of non-test classes injecting it)
	const reverseDiCounts: Record<string, number> = {};
	for (const ci of classInjections) {
		if (ci.isTest) {
			continue;
		}
		for (const svc of ci.injectedServices) {
			reverseDiCounts[svc] = (reverseDiCounts[svc] ?? 0) + 1;
		}
	}

	const topServices = services
		.map(s => ({
			decoratorName: s.decoratorName,
			serviceId: s.serviceId,
			file: s.file,
			line: s.line,
			layer: s.layer,
			nonTestDependentClasses: reverseDiCounts[s.decoratorName] ?? 0,
			implementations: singletons.filter(b => b.decoratorName === s.decoratorName).map(b => ({
				implClass: b.implClass,
				instantiationType: b.instantiationType,
				registrationKind: b.registrationKind,
				file: b.file,
				line: b.line,
				partition: b.partition,
			})),
		}))
		.sort((a, b) => b.nonTestDependentClasses - a.nonTestDependentClasses);

	const summary = {
		generatedAt: new Date().toISOString(),
		durationMs: Date.now() - startedAt,
		totalTsModulesScanned: modules.length,
		nonTestModulesCount: modules.filter(m => !m.isTest).length,
		testModulesCount: modules.filter(m => m.isTest).length,
		totalLocScanned: modules.reduce((acc, m) => acc + m.loc, 0),
		serviceDecoratorsCount: services.length,
		singletonBindingsCount: singletons.length,
		classesWithDiCount: classInjections.length,
		nonTestClassesWithDiCount: classInjections.filter(c => !c.isTest).length,
		totalInjectionEdgesCount: classInjections.reduce((acc, c) => acc + c.injectedServices.length, 0),
		registerAction2Count: actions.length,
		workbenchAndEditorContribsCount: workbenchContribs.length,
		commandsRegistryCallsCount: commands.length,
		menuRegistryCallsCount: menus.length,
		configurationRegistrationsCount: configs.length,
		totalSettingKeysDeclared: configs.reduce((acc, c) => acc + c.settingKeys.length, 0),
		storageCallSitesCount: storageCalls.length,
		ipcAndRpcStaticEntriesCount: ipcEntries.length,
		layerAnomaliesAndExceptionsCount: anomalies.length,
		verticalLayerEdges,
		horizontalPartitionEdges,
	};

	const codegraph = {
		summary,
		anomalies,
		topServices: topServices.slice(0, 100),
		services,
		singletons,
		classInjections,
		actions,
		workbenchContribs,
		commands,
		menus,
		configs,
		modules,
	};

	fs.writeFileSync(path.join(staticOutDir, 'vespra-codegraph.json'), JSON.stringify(codegraph, null, 2));
	fs.writeFileSync(path.join(staticOutDir, 'vespra-codegraph-summary.json'), JSON.stringify({
		summary,
		anomalies,
		top60Services: topServices.slice(0, 60),
	}, null, 2));
	fs.writeFileSync(path.join(dbOutDir, 'static-storage-keys.json'), JSON.stringify({
		generatedAt: summary.generatedAt,
		totalStorageCallSites: storageCalls.length,
		uniqueLiteralKeysCount: new Set(storageCalls.filter(s => s.keyIsLiteral).map(s => s.key)).size,
		calls: storageCalls,
	}, null, 2));

	// Build merged electron-ipc-triage.json (combining AST IPC/RPC/AHP + hexvero summary if available)
	let hexveroSummary: unknown = null;
	const hexveroAnalyzePath = path.join(staticOutDir, 'hexvero-analyze-out.json');
	const hexveroAuditPath = path.join(staticOutDir, 'hexvero-audit-out.json');
	if (fs.existsSync(hexveroAnalyzePath)) {
		try {
			const hv = JSON.parse(fs.readFileSync(hexveroAnalyzePath, 'utf8')) as Record<string, unknown>;
			const auditObj = fs.existsSync(hexveroAuditPath)
				? JSON.parse(fs.readFileSync(hexveroAuditPath, 'utf8'))
				: null;
			hexveroSummary = {
				tool: 'hexvero@0.12.0',
				summary: hv.summary ?? null,
				findings: hv.findings ?? [],
				limitations: hv.limitations ?? [],
				electronegativityAudit: auditObj,
			};
		} catch {
			// Ignore parse failure on oversized dump
		}
	}

	const ipcByKind: Record<string, number> = {};
	for (const e of ipcEntries) {
		ipcByKind[e.kind] = (ipcByKind[e.kind] ?? 0) + 1;
	}

	const ipcTriage = {
		generatedAt: summary.generatedAt,
		countsByKind: ipcByKind,
		totalEntries: ipcEntries.length,
		contextBridges: ipcEntries.filter(e => e.kind === 'context-bridge'),
		electronIpcChannels: ipcEntries.filter(e => e.kind === 'electron-ipc'),
		ipcChannelRegistrations: ipcEntries.filter(e => e.kind === 'ipc-channel-register'),
		ipcChannelClients: ipcEntries.filter(e => e.kind === 'ipc-channel-get'),
		proxyChannels: ipcEntries.filter(e => e.kind === 'proxy-channel'),
		extHostRpcActors: ipcEntries.filter(e => e.kind === 'exthost-rpc'),
		agentHostProtocolConstants: ipcEntries.filter(e => e.kind === 'ahp-protocol'),
		hexveroOutBundleTriage: hexveroSummary,
	};

	fs.writeFileSync(path.join(staticOutDir, 'electron-ipc-triage.json'), JSON.stringify(ipcTriage, null, 2));

	console.log(JSON.stringify({
		durationMs: summary.durationMs,
		modules: summary.totalTsModulesScanned,
		nonTestModules: summary.nonTestModulesCount,
		loc: summary.totalLocScanned,
		services: summary.serviceDecoratorsCount,
		singletons: summary.singletonBindingsCount,
		classesWithDi: summary.classesWithDiCount,
		injectionEdges: summary.totalInjectionEdgesCount,
		actions: summary.registerAction2Count,
		workbenchContribs: summary.workbenchAndEditorContribsCount,
		commands: summary.commandsRegistryCallsCount,
		menus: summary.menuRegistryCallsCount,
		configs: summary.configurationRegistrationsCount,
		settingKeys: summary.totalSettingKeysDeclared,
		storageCallSites: summary.storageCallSitesCount,
		ipcEntries: summary.ipcAndRpcStaticEntriesCount,
		anomalies: summary.layerAnomaliesAndExceptionsCount,
	}, null, 2));
}

main();
