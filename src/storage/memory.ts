import type { Doc, OutboxEntry, Storage } from '../types';

/**
 * Almacenamiento en memoria. Sirve para pruebas y para el demo del navegador;
 * en producción se cambia por IndexedDB o SQLite implementando la misma interfaz.
 */
export class MemoryStorage implements Storage {
  private docs = new Map<string, Doc>();
  private outbox = new Map<string, OutboxEntry>();
  private cursor: string | null = null;

  async getDoc(id: string): Promise<Doc | undefined> {
    return this.docs.get(id);
  }

  async listDocs(): Promise<Doc[]> {
    return [...this.docs.values()];
  }

  async putDoc(doc: Doc): Promise<void> {
    this.docs.set(doc.id, doc);
  }

  async getCursor(): Promise<string | null> {
    return this.cursor;
  }

  async setCursor(cursor: string): Promise<void> {
    this.cursor = cursor;
  }

  async listOutbox(): Promise<OutboxEntry[]> {
    return [...this.outbox.values()];
  }

  async putOutbox(entry: OutboxEntry): Promise<void> {
    this.outbox.set(entry.id, entry);
  }

  async removeOutbox(id: string): Promise<void> {
    this.outbox.delete(id);
  }
}
