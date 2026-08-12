import { mergeDocs } from './merge';
import type { Doc, OutboxEntry, Storage } from './types';

export interface BackoffOptions {
  /** Espera inicial tras el primer fallo, en milisegundos. */
  baseMs?: number;
  /** Tope de la espera, para no dejar un cambio parado media hora. */
  maxMs?: number;
  /** Intentos antes de marcar la entrada como atascada. */
  maxAttempts?: number;
}

const DEFAULTS: Required<BackoffOptions> = {
  baseMs: 1_000,
  maxMs: 60_000,
  maxAttempts: 10,
};

/**
 * Cola de cambios pendientes de subir.
 *
 * Dos decisiones que importan:
 *  - Se guarda **un documento por entrada**: si el mismo documento se edita
 *    cinco veces sin conexión, no se suben cinco veces, se fusiona la entrada.
 *  - El reintento es exponencial con tope, para no martillear un servidor caído.
 */
export class Outbox {
  private readonly options: Required<BackoffOptions>;

  constructor(
    private readonly storage: Storage,
    options: BackoffOptions = {},
  ) {
    this.options = { ...DEFAULTS, ...options };
  }

  /** Encola un cambio, fusionándolo con lo que ya hubiera de ese documento. */
  async enqueue(doc: Doc): Promise<void> {
    const pending = await this.storage.listOutbox();
    const existing = pending.find((entry) => entry.doc.id === doc.id);

    if (existing) {
      await this.storage.putOutbox({
        ...existing,
        doc: mergeDocs(existing.doc, doc),
        // Un cambio nuevo merece un intento inmediato.
        attempts: 0,
        nextAttemptAt: 0,
        lastError: undefined,
      });
      return;
    }

    await this.storage.putOutbox({
      id: `${doc.id}#${pending.length}#${Math.random().toString(36).slice(2, 8)}`,
      doc,
      attempts: 0,
      nextAttemptAt: 0,
    });
  }

  /** Entradas que toca reintentar ahora y que no están atascadas. */
  async due(now: number): Promise<OutboxEntry[]> {
    const pending = await this.storage.listOutbox();
    return pending.filter(
      (entry) => entry.nextAttemptAt <= now && entry.attempts < this.options.maxAttempts,
    );
  }

  async stuck(): Promise<OutboxEntry[]> {
    const pending = await this.storage.listOutbox();
    return pending.filter((entry) => entry.attempts >= this.options.maxAttempts);
  }

  async ack(entries: OutboxEntry[]): Promise<void> {
    for (const entry of entries) await this.storage.removeOutbox(entry.id);
  }

  /** Marca el fallo y calcula cuándo volver a intentarlo. */
  async fail(entries: OutboxEntry[], now: number, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    for (const entry of entries) {
      const attempts = entry.attempts + 1;
      await this.storage.putOutbox({
        ...entry,
        attempts,
        nextAttemptAt: now + this.delayFor(attempts),
        lastError: message,
      });
    }
  }

  delayFor(attempts: number): number {
    const raw = this.options.baseMs * 2 ** (attempts - 1);
    return Math.min(this.options.maxMs, raw);
  }

  async size(): Promise<number> {
    return (await this.storage.listOutbox()).length;
  }
}
