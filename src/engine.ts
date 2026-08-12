import * as hlc from './hlc';
import { materialize, mergeDocs } from './merge';
import { Outbox, type BackoffOptions } from './outbox';
import { OfflineError, type Doc, type Field, type Storage, type Transport } from './types';

export interface EngineOptions {
  storage: Storage;
  transport: Transport;
  /** Identificador estable del dispositivo. */
  node: string;
  /** Inyectable para poder probar el tiempo sin esperar. */
  now?: () => number;
  backoff?: BackoffOptions;
}

export interface SyncReport {
  pushed: number;
  pulled: number;
  pending: number;
  /** Documentos que cambiaron por efecto de la sincronización. */
  touched: string[];
  offline: boolean;
}

/**
 * Motor de sincronización offline-first.
 *
 * Todas las escrituras son locales e inmediatas: la interfaz nunca espera a la
 * red. La sincronización empuja primero lo propio y luego trae lo ajeno, para
 * que el servidor ya tenga nuestros cambios cuando calcule qué devolvernos.
 */
export class SyncEngine {
  private readonly storage: Storage;
  private readonly transport: Transport;
  private readonly outbox: Outbox;
  private readonly now: () => number;
  private clock: hlc.Hlc;
  private syncing: Promise<SyncReport> | null = null;

  constructor(options: EngineOptions) {
    this.storage = options.storage;
    this.transport = options.transport;
    this.now = options.now ?? (() => Date.now());
    this.clock = hlc.create(options.node, this.now());
    this.outbox = new Outbox(this.storage, options.backoff);
  }

  get node(): string {
    return this.clock.node;
  }

  // ---------- Escritura local ----------

  /** Crea o actualiza campos de un documento. Devuelve el documento fusionado. */
  async put(id: string, patch: Record<string, unknown>): Promise<Doc> {
    this.clock = hlc.tick(this.clock, this.now());
    const ts = hlc.encode(this.clock);

    const fields: Record<string, Field> = {};
    for (const [name, value] of Object.entries(patch)) fields[name] = { value, ts };

    const change: Doc = { id, fields };
    const merged = mergeDocs(await this.storage.getDoc(id), change);

    await this.storage.putDoc(merged);
    await this.outbox.enqueue(change);
    return merged;
  }

  /** Borra con lápida, para que el borrado también se propague. */
  async remove(id: string): Promise<void> {
    this.clock = hlc.tick(this.clock, this.now());
    const change: Doc = { id, fields: {}, deleted: { ts: hlc.encode(this.clock) } };

    await this.storage.putDoc(mergeDocs(await this.storage.getDoc(id), change));
    await this.outbox.enqueue(change);
  }

  // ---------- Lectura ----------

  async get<T extends Record<string, unknown>>(id: string): Promise<T | undefined> {
    const doc = await this.storage.getDoc(id);
    return doc ? materialize<T>(doc) : undefined;
  }

  /** Documentos vivos, ya sin lápidas ni sellos. */
  async list<T extends Record<string, unknown>>(): Promise<T[]> {
    const docs = await this.storage.listDocs();
    return docs.map((doc) => materialize<T>(doc)).filter((doc): doc is T => doc !== undefined);
  }

  async pending(): Promise<number> {
    return this.outbox.size();
  }

  // ---------- Sincronización ----------

  /**
   * Empuja lo pendiente y trae lo nuevo. Si ya hay una sincronización en curso
   * devuelve la misma promesa, para que pulsar dos veces no duplique el envío.
   */
  async sync(): Promise<SyncReport> {
    if (this.syncing) return this.syncing;
    this.syncing = this.run().finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  private async run(): Promise<SyncReport> {
    const report: SyncReport = {
      pushed: 0,
      pulled: 0,
      pending: 0,
      touched: [],
      offline: false,
    };

    const due = await this.outbox.due(this.now());

    if (due.length > 0) {
      try {
        await this.transport.push(due.map((entry) => entry.doc));
        await this.outbox.ack(due);
        report.pushed = due.length;
      } catch (error) {
        await this.outbox.fail(due, this.now(), error);
        report.offline = error instanceof OfflineError;
        report.pending = await this.outbox.size();
        // Sin red no tiene sentido intentar el pull: se corta aquí.
        if (report.offline) return report;
      }
    }

    try {
      const since = await this.storage.getCursor();
      const { changes, cursor } = await this.transport.pull(since);

      for (const incoming of changes) {
        this.absorbClock(incoming);
        const merged = mergeDocs(await this.storage.getDoc(incoming.id), incoming);
        await this.storage.putDoc(merged);
        report.touched.push(incoming.id);
      }

      await this.storage.setCursor(cursor);
      report.pulled = changes.length;
    } catch (error) {
      report.offline = report.offline || error instanceof OfflineError;
      if (!report.offline) throw error;
    }

    report.pending = await this.outbox.size();
    return report;
  }

  /** Adelanta el reloj local con los sellos recibidos, para no quedar atrás. */
  private absorbClock(doc: Doc): void {
    const stamps = Object.values(doc.fields).map((field) => field.ts);
    if (doc.deleted) stamps.push(doc.deleted.ts);

    for (const stamp of stamps) {
      this.clock = hlc.merge(this.clock, hlc.decode(stamp), this.now());
    }
  }
}
