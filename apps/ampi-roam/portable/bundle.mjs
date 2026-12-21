#!/usr/bin/env node
// Purpose: verify and install portable Pi Roam plugins without Git or a package registry.
// Scope: `hc.ampi` from this HC checkout and `hc.compact-threshold` from this folder.
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(root, "..");
const manifestPath = join(root, "bundle-manifest.json");

function usage() {
	console.error("Usage: bundle.mjs verify | seal | stage <folder> | install <plugin-root> <backup-root>");
	process.exit(2);
}

function safeRelative(path) {
	return typeof path === "string" && path !== "" && !isAbsolute(path) && !path.split(/[\\/]/).some((part) => part === ".." || part === ".");
}

function within(parent, child) {
	const path = relative(parent, child);
	return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function filesUnder(folder) {
	const files = [];
	for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
		if (entry.isSymbolicLink()) throw new Error(`symbolic links are not allowed in a plugin bundle: ${entry.name}`);
		const path = join(folder, entry.name);
		if (entry.isDirectory()) files.push(...(await filesUnder(path)).map((one) => join(entry.name, one)));
		else if (entry.isFile()) files.push(entry.name);
		else throw new Error(`unsupported plugin bundle entry: ${entry.name}`);
	}
	return files;
}

async function digest(path) {
	return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function readManifest() {
	const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
	if (manifest.format !== 1 || !Array.isArray(manifest.plugins)) throw new Error(`unsupported bundle manifest: ${manifestPath}`);
	const names = manifest.plugins.map((plugin) => plugin.name).sort();
	if (JSON.stringify(names) !== JSON.stringify(["hc.ampi", "hc.compact-threshold"])) throw new Error("bundle manifest must list hc.ampi and hc.compact-threshold exactly once");
	return manifest;
}

function sourcePath(file) {
	const parts = typeof file.source === "string" ? file.source.split(/[\\/]/) : [];
	const appRelative = parts[0] === ".." && parts.length > 1 && parts.slice(1).every((part) => part !== "" && part !== "." && part !== "..");
	if (!safeRelative(file.source) && !appRelative) throw new Error(`unsafe plugin source path: ${file.source}`);
	const path = resolve(root, file.source);
	if (!within(appRoot, path) && !within(root, path)) throw new Error(`plugin source leaves the portable checkout: ${file.source}`);
	return path;
}

async function verifyPlugin(plugin) {
	if (!/^[a-z0-9][a-z0-9-]*$/.test(plugin.folder) || typeof plugin.name !== "string" || typeof plugin.version !== "string")
		throw new Error("invalid plugin descriptor in bundle manifest");
	if (plugin.files === null || typeof plugin.files !== "object" || Array.isArray(plugin.files)) throw new Error(`invalid file map for ${plugin.name}`);
	const expected = Object.keys(plugin.files).sort();
	if (expected.length === 0) throw new Error(`no files listed for ${plugin.name}`);
	const pluginJson = expected.find((path) => path === "plugin.json");
	if (pluginJson === undefined) throw new Error(`${plugin.name} has no plugin.json`);
	for (const [destination, file] of Object.entries(plugin.files)) {
		if (!safeRelative(destination) || !file || typeof file.source !== "string" || typeof file.sha256 !== "string")
			throw new Error(`invalid file record for ${plugin.name}: ${destination}`);
		if ((await digest(sourcePath(file))) !== file.sha256) throw new Error(`SHA-256 mismatch in ${plugin.name}: ${destination}`);
	}
	const manifest = JSON.parse(await readFile(sourcePath(plugin.files[pluginJson]), "utf8"));
	if (manifest.name !== plugin.name || manifest.version !== plugin.version) throw new Error(`plugin identity differs from bundle manifest: ${plugin.name}`);
}

async function verify() {
	const manifest = await readManifest();
	for (const plugin of manifest.plugins) await verifyPlugin(plugin);
	return manifest;
}

async function seal() {
	const manifest = await readManifest();
	for (const plugin of manifest.plugins) {
		for (const file of Object.values(plugin.files)) file.sha256 = await digest(sourcePath(file));
	}
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
	console.log(`sealed ${manifest.plugins.length} plugin bundles`);
}

async function copyPlugin(plugin, destination) {
	await mkdir(destination, { recursive: true, mode: 0o700 });
	for (const [path, file] of Object.entries(plugin.files)) {
		const target = join(destination, path);
		await mkdir(dirname(target), { recursive: true, mode: 0o700 });
		await writeFile(target, await readFile(sourcePath(file)), { mode: 0o600 });
	}
}

async function verifyInstalled(plugin, folder) {
	const files = (await filesUnder(folder)).sort();
	const expected = Object.keys(plugin.files).sort();
	if (JSON.stringify(files) !== JSON.stringify(expected)) throw new Error(`installed file list differs for ${plugin.name}`);
	for (const [path, file] of Object.entries(plugin.files)) {
		if ((await digest(join(folder, path))) !== file.sha256) throw new Error(`installed SHA-256 mismatch in ${plugin.name}: ${path}`);
	}
}

async function stage(folder) {
	const manifest = await verify();
	const destination = resolve(folder);
	await mkdir(destination, { recursive: true, mode: 0o700 });
	if ((await readdir(destination)).length !== 0) throw new Error(`${destination} must be empty before staging plugin checks`);
	for (const plugin of manifest.plugins) {
		const target = join(destination, plugin.folder);
		await copyPlugin(plugin, target);
		await verifyInstalled(plugin, target);
	}
	console.log(`staged ${manifest.plugins.length} verified plugins`);
}

async function install(pluginRoot, backupRoot) {
	const manifest = await verify();
	const destinationRoot = resolve(pluginRoot);
	const backups = resolve(backupRoot);
	if (within(destinationRoot, backups)) throw new Error("plugin backups must be outside the active plugin root");
	await mkdir(destinationRoot, { recursive: true, mode: 0o700 });
	for (const plugin of manifest.plugins) {
		const destination = join(destinationRoot, plugin.folder);
		const stageFolder = join(destinationRoot, `.${plugin.folder}.install-${process.pid}`);
		await rm(stageFolder, { recursive: true, force: true });
		await copyPlugin(plugin, stageFolder);
		await verifyInstalled(plugin, stageFolder);
		let backup;
		try {
			const stat = await lstat(destination);
			if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${destination} exists and is not a regular plugin directory`);
			const oldManifest = JSON.parse(await readFile(join(destination, "plugin.json"), "utf8"));
			if (oldManifest.name !== plugin.name) throw new Error(`${destination} belongs to a different plugin and was left untouched`);
			await mkdir(backups, { recursive: true, mode: 0o700 });
			backup = join(backups, `${plugin.folder}-${new Date().toISOString().replaceAll(/[-:.TZ]/g, "")}-${process.pid}`);
			await rename(destination, backup);
		} catch (error) {
			if (error?.code !== "ENOENT") {
				await rm(stageFolder, { recursive: true, force: true });
				throw error;
			}
		}
		try {
			await rename(stageFolder, destination);
		} catch (error) {
			if (backup !== undefined) await rename(backup, destination).catch(() => undefined);
			await rm(stageFolder, { recursive: true, force: true });
			throw error;
		}
		await verifyInstalled(plugin, destination);
	}
	console.log(`installed ${manifest.plugins.length} verified plugins`);
}

const [command, ...args] = process.argv.slice(2);
try {
	if (command === "verify" && args.length === 0) {
		const manifest = await verify();
		console.log(`verified ${manifest.plugins.length} plugin bundles`);
	} else if (command === "seal" && args.length === 0) await seal();
	else if (command === "stage" && args.length === 1) await stage(args[0]);
	else if (command === "install" && args.length === 2) await install(args[0], args[1]);
	else usage();
} catch (error) {
	console.error(`bundle: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
}
