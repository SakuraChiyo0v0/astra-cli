import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { EpicSession } from './api.js';

// 凭证存 <ASTRA_HOME>/epic.json（600），不回显 access token。
export function astraHome(): string {
  return process.env.ASTRA_HOME || join(homedir(), '.astra');
}

function credPath(): string {
  return join(astraHome(), 'epic.json');
}

export async function loadSession(): Promise<EpicSession | null> {
  try {
    const raw = await fs.readFile(credPath(), 'utf8');
    const s = JSON.parse(raw) as EpicSession;
    return s?.accessToken && s?.accountId ? s : null;
  } catch {
    return null;
  }
}

export async function saveSession(s: EpicSession): Promise<void> {
  await fs.mkdir(astraHome(), { recursive: true });
  const p = credPath();
  await fs.writeFile(p, JSON.stringify(s, null, 2), { mode: 0o600 });
  await fs.chmod(p, 0o600).catch(() => {});
}

export async function clearSession(): Promise<void> {
  await fs.rm(credPath(), { force: true });
}

/** 脱敏回显：只给 accountId 与过期时间，不给 token。 */
export function maskSession(s: EpicSession) {
  return {
    accountId: s.accountId,
    displayName: s.displayName ?? null,
    expiresAt: s.expiresAt ?? null,
    expired: s.expiresAt ? s.expiresAt < Date.now() : null,
  };
}
