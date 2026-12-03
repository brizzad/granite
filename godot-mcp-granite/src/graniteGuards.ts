import { existsSync, readdirSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, posix as posixPath, relative, resolve } from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export interface GraniteGuardResult {
  allowed: boolean;
  reason?: string;
  suggestions?: string[];
}

export interface GraniteOpenNote {
  id: string;
  number?: number;
  target: string;
  target_kind?: string;
  context_items?: string[];
  scene_context?: string;
  note: string;
  author: string;
  resolved?: boolean;
}

function graniteConfigDir(): string {
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    return join(base, 'granite');
  }
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(base, 'granite');
}

function readJsonFile(path: string): any | null {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
}

export function getCurrentGraniteLogin(): string {
  const cfgDir = graniteConfigDir();
  const acc = readJsonFile(join(cfgDir, 'account.json'));
  if (acc?.login && typeof acc.login === 'string') {
    return acc.login.trim().toLowerCase();
  }
  const gh = readJsonFile(join(cfgDir, 'github-auth.json'));
  if (gh?.login && typeof gh.login === 'string') {
    return gh.login.trim().toLowerCase();
  }
  return '';
}

/**
 * 1. Auto-detect custom `godot-granite` editor binaries built alongside Granite.
 */
export function findGraniteGodotBinaries(): string[] {
  const candidates: string[] = [];
  if (process.env.GRANITE_GODOT_PATH) {
    candidates.push(process.env.GRANITE_GODOT_PATH);
  }

  const binDirs = [
    resolve(__dirname, '..', '..', 'godot-granite'),
    resolve(__dirname, '..', '..', 'godot-granite', 'bin'),
    resolve(__dirname, '..', '..', '..', 'godot-granite'),
    resolve(__dirname, '..', '..', '..', 'godot-granite', 'bin'),
  ];

  for (const dir of binDirs) {
    if (!existsSync(dir)) continue;
    try {
      const files = readdirSync(dir);
      for (const f of files) {
        const lower = f.toLowerCase();
        if (!lower.startsWith('godot')) continue;
        if (lower.endsWith('.debugsymbols') || lower.endsWith('.pdb') || lower.endsWith('_console.exe') || lower.endsWith('.console.exe')) {
          continue;
        }
        if (process.platform === 'win32' && !lower.endsWith('.exe')) continue;
        if (process.platform !== 'win32' && lower.endsWith('.exe')) continue;
        if (lower.includes('granite') || lower.includes('editor') || lower.includes('mono_win64')) {
          candidates.push(join(dir, f));
        }
      }
    } catch {
      // ignore unreadable dirs
    }
  }

  return candidates;
}

function normalizeRelPath(projectPath: string, rawPath: string): string {
  let clean = rawPath.trim().replace(/^res:\/\//i, '').replace(/\\/g, '/');
  if (clean.startsWith('/') || /^[A-Za-z]:\//.test(clean)) {
    const rel = relative(projectPath, clean).replace(/\\/g, '/');
    if (!rel.startsWith('..')) clean = rel;
  }
  clean = posixPath.normalize(clean);
  if (clean === '.') return '';
  return clean.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
}

function globMatches(pattern: string, targetPath: string): boolean {
  const pat = posixPath.normalize(pattern.trim().replace(/\\/g, '/')).replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
  const tgt = posixPath.normalize(targetPath.trim().replace(/\\/g, '/')).replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
  if (!pat) return false;
  // Escape regex specials except * and ?
  const escaped = pat.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexStr =
    '^' +
    escaped
      .replace(/\*\*\//g, '___DOUBLE_STAR_SLASH___')
      .replace(/\*\*/g, '___DOUBLE_STAR___')
      .replace(/\*/g, '[^/]*')
      .replace(/___DOUBLE_STAR_SLASH___/g, '(?:.*/)?')
      .replace(/___DOUBLE_STAR___/g, '.*')
      .replace(/\?/g, '.') +
    '$';
  try {
    return new RegExp(regexStr, 'i').test(tgt);
  } catch {
    return pat.toLowerCase() === tgt.toLowerCase();
  }
}

function lookupCaseInsensitive<T>(obj: Record<string, T> | undefined | null, key: string): T | null {
  if (!obj || !key) return null;
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(obj)) {
    if (k.trim().toLowerCase() === lower) {
      return v;
    }
  }
  return null;
}

/**
 * 2. Check `.granite/team-permissions.json` & `.granite/team-policy.json`
 * before mutating Godot scenes or project files.
 */
export function checkGranitePermissionGuard(
  projectPath: string,
  targetPaths: string[],
  options?: { requireProtectedEdit?: boolean }
): GraniteGuardResult {
  const login = getCurrentGraniteLogin();

  const graniteDir = join(projectPath, '.granite');
  const policy = readJsonFile(join(graniteDir, 'team-policy.json'));
  const permsFile = readJsonFile(join(graniteDir, 'team-permissions.json'));
  const ownerLogin = String(permsFile?.owner_login || 'brizzad').trim().toLowerCase() || 'brizzad';
  if (login && login === ownerLogin) {
    return { allowed: true };
  }

  const memberEntry = lookupCaseInsensitive<any>(permsFile?.members, login);
  const effPerms = memberEntry?.permissions || permsFile?.default_member_permissions || {};
  const canEditProtected = Boolean(effPerms.can_edit_protected_files);

  if (options?.requireProtectedEdit && !canEditProtected) {
    return {
      allowed: false,
      reason: `Granite Protection: this project-wide operation touches protected scenes/resources and requires 'can_edit_protected_files' (managed by @${ownerLogin}).`,
      suggestions: [
        `Ask @${ownerLogin} in Discord or Granite Permissions to grant \`can_edit_protected_files\`, or edit only scenes inside your assigned folder.`,
      ],
    };
  }

  const protectedGlobs: string[] = Array.isArray(policy?.admin_only_paths)
    ? policy.admin_only_paths
    : ['project.godot', 'scenes/main/Main.tscn', '.granite/**'];

  const policyAllowed = lookupCaseInsensitive<string[]>(policy?.member_allowed_paths, login);
  const allowedGlobs: string[] =
    (Array.isArray(effPerms.allowed_paths) && effPerms.allowed_paths.length > 0
      ? effPerms.allowed_paths
      : Array.isArray(policyAllowed)
        ? policyAllowed
        : []) || [];

  for (const raw of targetPaths) {
    if (!raw || !raw.trim()) continue;
    const rel = normalizeRelPath(projectPath, raw);
    if (!rel) continue;

    if (!canEditProtected && protectedGlobs.some((g) => globMatches(g, rel))) {
      return {
        allowed: false,
        reason: `Granite Protection: '${rel}' is a protected admin-only file (managed by @${ownerLogin}).`,
        suggestions: [
          `Ask @${ownerLogin} in Discord or Granite Permissions to grant \`can_edit_protected_files\`, or edit a scene in your assigned folder instead.`,
        ],
      };
    }

    if (allowedGlobs.length > 0 && !allowedGlobs.some((g) => globMatches(g, rel))) {
      return {
        allowed: false,
        reason: `Granite Scope Guard: '${rel}' is outside your allowed AI edit paths (${allowedGlobs.join(', ')}).`,
        suggestions: [
          `Work inside your assigned folder(s) or ask @${ownerLogin} to update your allowed paths in Granite -> Account & Permissions.`,
        ],
      };
    }
  }

  return { allowed: true };
}

/**
 * 3. Check Git LFS locks so an AI never overwrites a `.tscn` or binary asset
 * that another teammate currently has locked.
 */
export function checkGitLfsLockGuard(
  projectPath: string,
  targetPaths: string[],
  options?: { blockIfAnyForeignLock?: boolean }
): GraniteGuardResult {
  if ((!targetPaths.length && !options?.blockIfAnyForeignLock) || !existsSync(join(projectPath, '.git'))) {
    return { allowed: true };
  }
  const login = getCurrentGraniteLogin();
  try {
    const out = execFileSync('git', ['lfs', 'locks', '--json'], {
      cwd: projectPath,
      encoding: 'utf-8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const locks: Array<{ path?: string; owner?: { name?: string } }> = JSON.parse(out || '[]');
    if (!Array.isArray(locks) || locks.length === 0) {
      return { allowed: true };
    }

    const isOwnedByCurrentUser = (ownerName: string): boolean => {
      const ownerLower = ownerName.trim().toLowerCase().replace(/^@/, '');
      return Boolean(login && ownerLower && ownerLower === login);
    };

    if (options?.blockIfAnyForeignLock) {
      for (const lock of locks) {
        const ownerName = String(lock.owner?.name || '').trim();
        if (!isOwnedByCurrentUser(ownerName)) {
          return {
            allowed: false,
            reason: `Git LFS Lock Guard: cannot run project-wide resave while '${lock.path}' is locked by ${ownerName || 'another teammate'}.`,
            suggestions: [
              `Coordinate with ${ownerName || 'your teammate'} in Discord #ai-chat to unlock '${lock.path}' first.`,
            ],
          };
        }
      }
      return { allowed: true };
    }

    for (const raw of targetPaths) {
      if (!raw || !raw.trim()) continue;
      const rel = normalizeRelPath(projectPath, raw).toLowerCase();
      if (!rel) continue;
      for (const lock of locks) {
        const lockedPath = normalizeRelPath(projectPath, String(lock.path || '')).toLowerCase();
        if (!lockedPath || lockedPath !== rel) continue;
        const ownerName = String(lock.owner?.name || '').trim();
        if (isOwnedByCurrentUser(ownerName)) {
          continue;
        }
        return {
          allowed: false,
          reason: `Git LFS Lock Guard: '${lock.path}' is currently locked by ${ownerName || 'another teammate'}.`,
          suggestions: [
            `Coordinate with ${ownerName || 'your teammate'} in Discord #ai-chat before editing '${lock.path}', or wait until they unlock it.`,
          ],
        };
      }
    }
  } catch {
    // git or git-lfs not installed / not an LFS repo — do not block
  }
  return { allowed: true };
}

/**
 * 4. Surface open Granite Notes from `.granite/notes.json` relevant to the
 * scene or asset the AI is inspecting/editing.
 */
export function getRelevantGraniteNotes(
  projectPath: string,
  targetPaths: string[]
): GraniteOpenNote[] {
  const data = readJsonFile(join(projectPath, '.granite', 'notes.json'));
  const rawList: GraniteOpenNote[] = Array.isArray(data)
    ? data
    : Array.isArray(data?.notes)
      ? data.notes
      : [];
  const open = rawList.filter((n) => n && !n.resolved);
  if (open.length === 0) return [];

  const normalizedTargets = targetPaths
    .filter((p) => Boolean(p && p.trim()))
    .map((p) => normalizeRelPath(projectPath, p).toLowerCase())
    .filter((p) => p.length > 0);

  return open.filter((n) => {
    const kind = String(n.target_kind || '').toLowerCase();
    if (kind === 'general' || String(n.target || '').toLowerCase() === 'general') {
      return true;
    }
    if (normalizedTargets.length === 0) return true;
    const haystacks = [
      String(n.target || ''),
      String(n.scene_context || ''),
      ...(Array.isArray(n.context_items) ? n.context_items.map(String) : []),
    ]
      .join(' ')
      .toLowerCase();
    return normalizedTargets.some((t) => {
      const base = t.split('/').pop() || '';
      return (t.length > 0 && haystacks.includes(t)) || (base.length > 0 && haystacks.includes(base));
    });
  });
}

export function formatGraniteNotesBanner(notes: GraniteOpenNote[]): string {
  if (!notes.length) return '';
  const lines = notes.slice(0, 8).map(
    (n) => `- [#${n.number ?? n.id}] (${n.target}) ${n.note} — @${n.author}`
  );
  return `\n\n[Granite Open Notes — mark resolved via granite_resolve_note when done]\n${lines.join('\n')}`;
}
