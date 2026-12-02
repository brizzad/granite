import { existsSync, readdirSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, relative, resolve } from 'path';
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
  let clean = rawPath.trim().replace(/^res:\/\//, '').replace(/\\/g, '/');
  if (clean.startsWith('/') || /^[A-Za-z]:\//.test(clean)) {
    const rel = relative(projectPath, clean).replace(/\\/g, '/');
    if (!rel.startsWith('..')) clean = rel;
  }
  return clean.replace(/^\/+/, '');
}

function globMatches(pattern: string, targetPath: string): boolean {
  const pat = pattern.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const tgt = targetPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!pat) return false;
  // Escape regex specials except * and ?
  const escaped = pat.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexStr =
    '^' +
    escaped
      .replace(/\*\*/g, '___DOUBLE_STAR___')
      .replace(/\*/g, '[^/]*')
      .replace(/___DOUBLE_STAR___/g, '.*')
      .replace(/\?/g, '.') +
    '$';
  try {
    return new RegExp(regexStr, 'i').test(tgt);
  } catch {
    return pat.toLowerCase() === tgt.toLowerCase();
  }
}

/**
 * 2. Check `.granite/team-permissions.json` & `.granite/team-policy.json`
 * before mutating Godot scenes or project files.
 */
export function checkGranitePermissionGuard(
  projectPath: string,
  targetPaths: string[]
): GraniteGuardResult {
  const login = getCurrentGraniteLogin();
  if (login === 'brizzad') {
    return { allowed: true };
  }

  const graniteDir = join(projectPath, '.granite');
  const policy = readJsonFile(join(graniteDir, 'team-policy.json'));
  const permsFile = readJsonFile(join(graniteDir, 'team-permissions.json'));

  const memberEntry = login && permsFile?.members ? permsFile.members[login] : null;
  const effPerms = memberEntry?.permissions || permsFile?.default_member_permissions || {};
  const canEditProtected = Boolean(effPerms.can_edit_protected_files);

  const protectedGlobs: string[] = Array.isArray(policy?.admin_only_paths)
    ? policy.admin_only_paths
    : ['project.godot', 'scenes/main/Main.tscn', '.granite/**'];

  const allowedGlobs: string[] =
    (Array.isArray(effPerms.allowed_paths) && effPerms.allowed_paths.length > 0
      ? effPerms.allowed_paths
      : login && Array.isArray(policy?.member_allowed_paths?.[login])
        ? policy.member_allowed_paths[login]
        : []) || [];

  for (const raw of targetPaths) {
    if (!raw || !raw.trim()) continue;
    const rel = normalizeRelPath(projectPath, raw);

    if (!canEditProtected && protectedGlobs.some((g) => globMatches(g, rel))) {
      return {
        allowed: false,
        reason: `Granite Protection: '${rel}' is a protected admin-only file (managed by @brizzad).`,
        suggestions: [
          'Ask @brizzad in Discord or Granite Permissions to grant `can_edit_protected_files`, or edit a scene in your assigned folder instead.',
        ],
      };
    }

    if (allowedGlobs.length > 0 && !allowedGlobs.some((g) => globMatches(g, rel))) {
      return {
        allowed: false,
        reason: `Granite Scope Guard: '${rel}' is outside your allowed AI edit paths (${allowedGlobs.join(', ')}).`,
        suggestions: [
          'Work inside your assigned folder(s) or ask @brizzad to update your allowed paths in Granite -> Account & Permissions.',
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
  targetPaths: string[]
): GraniteGuardResult {
  if (!targetPaths.length || !existsSync(join(projectPath, '.git'))) {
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

    for (const raw of targetPaths) {
      if (!raw || !raw.trim()) continue;
      const rel = normalizeRelPath(projectPath, raw).toLowerCase();
      for (const lock of locks) {
        const lockedPath = String(lock.path || '').replace(/\\/g, '/').toLowerCase();
        if (!lockedPath || lockedPath !== rel) continue;
        const ownerName = String(lock.owner?.name || '').trim();
        const ownerLower = ownerName.toLowerCase();
        // Allow if the lock is owned by the current user
        if (login && ownerLower && (ownerLower === login || ownerLower.includes(login))) {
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
    .map((p) => normalizeRelPath(projectPath, p).toLowerCase());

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
    return normalizedTargets.some((t) => haystacks.includes(t) || haystacks.includes(t.split('/').pop() || ''));
  });
}

export function formatGraniteNotesBanner(notes: GraniteOpenNote[]): string {
  if (!notes.length) return '';
  const lines = notes.slice(0, 8).map(
    (n) => `- [#${n.id}] (${n.target}) ${n.note} — @${n.author}`
  );
  return `\n\n[Granite Open Notes — mark resolved via granite_resolve_note when done]\n${lines.join('\n')}`;
}
