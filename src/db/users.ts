import { eq } from 'drizzle-orm';
import { getDb } from './index.ts';
import { users } from './schema.ts';

export interface DbUserRecord {
  id: number;
  uid: string;
  email: string;
  createdAt: Date;
  updatedAt: Date;
}

export async function getOrCreateUser(uid: string, email: string): Promise<DbUserRecord> {
  try {
    const db = getDb();
    const safeUid = uid.trim();
    const safeEmail = email.trim().toLowerCase();
    const [row] = await db
      .insert(users)
      .values({
        uid: safeUid,
        email: safeEmail,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: safeEmail,
          updatedAt: new Date(),
        },
      })
      .returning();

    if (!row) {
      throw new Error('User upsert returned no row');
    }
    return row;
  } catch (error) {
    console.error('Failed to upsert user:', error instanceof Error ? error.message : 'Unknown error');
    throw new Error('Failed to access user profile.', { cause: error });
  }
}

export async function getUserByUid(uid: string): Promise<DbUserRecord | null> {
  try {
    const db = getDb();
    const [row] = await db.select().from(users).where(eq(users.uid, uid.trim())).limit(1);
    return row ?? null;
  } catch (error) {
    console.error('Failed to load user:', error instanceof Error ? error.message : 'Unknown error');
    throw new Error('Failed to load user profile.', { cause: error });
  }
}
