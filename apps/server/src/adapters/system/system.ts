/** Adaptateurs « système » : horloge, minuteries, aléa cryptographique, verrous en mémoire. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Clock, Crypto, Locks, Logger, Scheduler } from '../../domain/ports';

export const systemClock: Clock = { now: () => Date.now() };

/** Minuteries nommées sur `setTimeout`. Une erreur de tâche est journalisée, jamais avalée. */
export class TimerScheduler implements Scheduler {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private stopped = false;

  constructor(private readonly logger: Logger) {}

  schedule(key: string, delayMs: number, task: () => Promise<void>): void {
    // Serveur en cours d'arrêt : la reprise au prochain démarrage reprogrammera les échéances.
    if (this.stopped) return;
    this.cancel(key);
    const timer = setTimeout(() => {
      this.timers.delete(key);
      task().catch((error: unknown) => {
        this.logger.error({ err: error, timer: key }, 'échec d’une tâche programmée');
      });
    }, delayMs);
    this.timers.set(key, timer);
  }

  cancel(key: string): void {
    const timer = this.timers.get(key);
    if (timer) clearTimeout(timer);
    this.timers.delete(key);
  }

  /** Annule toutes les minuteries et refuse les suivantes (arrêt du serveur). */
  stop(): void {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  get size(): number {
    return this.timers.size;
  }
}

export const nodeCrypto: Crypto = {
  uuid: () => randomUUID(),
  // 63 bits : la graine tient dans un bigint PostgreSQL signé.
  matchSeed: () => (randomBytes(8).readBigUInt64BE() >> 1n).toString(),
  opaqueToken: () => randomBytes(32).toString('base64url'),
  sha256: (text) => createHash('sha256').update(text, 'utf8').digest('hex'),
};

/**
 * Verrou exclusif par clé, en mémoire. Suffisant tant qu'une partie est rattachée à une seule
 * instance (cahier des charges, section 5) ; un verrou Redis le remplacera en V2 multi-instances.
 */
export class KeyedMutex implements Locks {
  private readonly tails = new Map<string, Promise<unknown>>();

  async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.tails.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
