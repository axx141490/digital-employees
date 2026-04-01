import { v4 as uuidv4 } from "uuid";
import { Session } from "./types";

const sessions = new Map<string, Session>();

export function createSession(name?: string): Session {
  const now = new Date().toISOString();
  const session: Session = {
    id: uuidv4(),
    name: name || `Session ${new Date().toLocaleString()}`,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  sessions.set(session.id, session);
  return session;
}

export function getSession(id: string): Session | undefined {
  return sessions.get(id);
}

export function listSessions(): Session[] {
  return Array.from(sessions.values()).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
}

export function deleteSession(id: string): boolean {
  return sessions.delete(id);
}

export function updateSession(session: Session): void {
  session.updatedAt = new Date().toISOString();
  sessions.set(session.id, session);
}

export function clearSessionHistory(id: string): boolean {
  const session = sessions.get(id);
  if (!session) return false;
  session.messages = [];
  session.updatedAt = new Date().toISOString();
  sessions.set(id, session);
  return true;
}
