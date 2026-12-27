import type { SessionPayload } from "./jwt";

const list = (raw: string | undefined) => (raw ?? "").split(",").map(x => x.trim()).filter(Boolean);

/** Stable subject IDs take precedence; legacy username allowlist remains supported. */
export function isSsoAdmin(sub: string | null, username: string | null): boolean {
  const subjects = list(process.env.SSO_ADMIN_SUBS);
  if (subjects.length) return !!sub && subjects.includes(sub);
  return !!username && list(process.env.SSO_ADMIN_USERNAMES).some(x => x.toLowerCase() === username.toLowerCase());
}

type UserState = {
  id: string; role: string; name: string; sessionVersion: number;
  rolePending: boolean; forcePasswordChange: boolean; authSource: string;
  ssoSub: string | null; ssoUsername: string | null;
};

export function currentSession(claim: SessionPayload, user: UserState | null): SessionPayload | null {
  if (!user || claim.uid !== user.id || claim.sv !== user.sessionVersion || claim.role !== user.role) return null;
  if (user.role === "ADMIN" && user.authSource === "SSO" && !isSsoAdmin(user.ssoSub, user.ssoUsername)) return null;
  return { uid: user.id, role: claim.role, name: user.name, sv: user.sessionVersion, rp: user.rolePending, mcp: user.forcePasswordChange };
}

export function restrictedSession(session: SessionPayload): boolean {
  return !!(session.rp || session.mcp);
}
