import { Prisma } from "@prisma/client";
import { db } from "./db";

// All state-machine mutations read and write in one serializable transaction.
// Retry only explicit write conflicts/deadlocks. Callbacks must contain no external side effects.
export async function serializable<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(fn, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if ((error as { code?: string })?.code !== "P2034" || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

export async function notifyTx(tx: Prisma.TransactionClient, userId: string, type: string, content: string, link: string) {
  await tx.notification.create({ data: { userId, type, content: content.slice(0, 2000), link: link.slice(0, 500) } });
}
