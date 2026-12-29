import { WorkspaceFolder } from "vscode-languageserver/node";
import Uri from "vscode-uri";
import { promises } from "fs";
import { delimiter, dirname, isAbsolute, resolve } from "path";
import { NavigatorSettings } from "./types";
import { getIncPaths } from "./utils";

const HIDDEN_DIRS = [
    // These hold unix sockets (D-Bus, docker, ssh-agent, X11, editor IPC). Neither a read-only mount nor a separate
    // network namespace prevents connecting to those, so they are replaced with empty directories instead.
    "/tmp",
    "/run",
    // Common locations for network shares and removable drives. An automount triggered from inside the sandbox could show up
    // writable, since bubblewrap only makes the mounts that exist at startup read-only.
    "/drives",
    "/smb",
    "/nfs",
    "/net",
    "/misc",
    "/mnt",
    "/media",
];

/**
 * Perl runs arbitrary code during "perl -c" (BEGIN blocks, use statements). If enabled, wrap the command with bubblewrap so
 * that this code has no network access and only a read-only view of the filesystem.
 * There is intentionally no fallback: if bwrap is missing or fails, the command must not run unprotected.
 */
export async function sandboxCommand(
    command: string,
    args: string[],
    requiredPaths: string[],
    workspaceFolders: WorkspaceFolder[] | null,
    settings: NavigatorSettings
): Promise<{ command: string; args: string[] }> {
    if (!settings.bubblewrapEnabled) return { command, args };

    const folders = (workspaceFolders ?? []).map((folder) => Uri.parse(folder.uri).fsPath);
    const incPaths = getIncPaths(workspaceFolders, settings).filter((arg) => arg !== "-I");
    const perl5lib = (settings.perlEnv?.PERL5LIB ?? process.env.PERL5LIB ?? "").split(delimiter).filter((path) => path);

    const bwrapArgs = ["--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL"];
    bwrapArgs.push("--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc");
    const hiddenDirs = await getHiddenDirs();
    hiddenDirs.forEach((dir) => bwrapArgs.push("--tmpfs", dir));

    // Perl itself is found via /run/current-system on NixOS
    const required = ["/run/current-system", ...(await getPerlPrefixes(command)), ...folders, ...incPaths, ...perl5lib, ...requiredPaths];
    const visible = await getPathsToRestore(required, hiddenDirs);
    visible.forEach((path) => bwrapArgs.push("--ro-bind-try", path, path));

    return { command: "bwrap", args: [...bwrapArgs, "--", command, ...args] };
}

// Returns a description of the problem if bubblewrap itself failed, as opposed to the perl code running inside of it.
export function getSandboxError(error: any, settings: NavigatorSettings): string | undefined {
    if (!settings.bubblewrapEnabled) return;
    if (error.code === "ENOENT") return "bwrap was not found. Install bubblewrap (Linux only) or disable perlnavigator.bubblewrapEnabled";
    return /^bwrap: .*/m.exec(error.stderr?.toString() ?? "")?.[0];
}

async function realpathOrUndefined(path: string): Promise<string | undefined> {
    try {
        return await promises.realpath(path);
    } catch (error) {
        return undefined; // Nonexistent paths are normal, both for include paths and hidden directories
    }
}

function isInside(path: string, dirs: string[]): boolean {
    return dirs.some((dir) => path.startsWith(dir + "/"));
}

// Bubblewrap can't mount over a missing directory or a symlink (e.g. /media -> /run/media), so find the real directories.
async function getHiddenDirs(): Promise<string[]> {
    const resolved = await Promise.all(HIDDEN_DIRS.map(realpathOrUndefined));
    const dirs = [...new Set(resolved.filter((dir): dir is string => !!dir && dir !== "/"))];
    return dirs.filter((dir) => !isInside(dir, dirs));
}

// A custom perl needs its whole installation, not only the executable (e.g. /mnt/perl/bin/perl uses /mnt/perl/lib)
async function getPerlPrefixes(command: string): Promise<string[]> {
    if (!isAbsolute(command)) return [];
    const real = await realpathOrUndefined(command);
    return [command, real ?? command].map((path) => dirname(dirname(path)));
}

// Finds which paths would be missing from the sandbox and need to be added back.
async function getPathsToRestore(paths: string[], hiddenDirs: string[]): Promise<string[]> {
    const restore = new Set<string>();
    for (const path of paths) {
        const absolute = resolve(path);
        // Never add back an entire hidden directory, as that would expose everything again.
        // The unresolved path may go through a symlinked hidden directory. That symlink still works inside the sandbox, so
        // only the real path is needed there.
        const real = await realpathOrUndefined(absolute);
        if (!real) continue;
        if (isInside(real, hiddenDirs)) restore.add(real);

        const realParent = await realpathOrUndefined(dirname(absolute));
        if (realParent && isInside(absolute, hiddenDirs) && realParent === dirname(absolute)) restore.add(absolute);
    }
    // Skip anything already covered by a parent folder
    const visible = [...restore].filter((path) => !isInside(path, [...restore]));

    // Trigger automounts now, so that they are already mounted when bubblewrap makes everything read-only. The trailing "/."
    // is needed because looking up the mount point itself does not trigger it.
    await Promise.all(visible.map((path) => promises.stat(path + "/.").catch(() => undefined)));
    return visible;
}
