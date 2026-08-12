import { mergeDocs } from './merge';
import { OfflineError, type Doc, type PullResult, type Transport } from './types';

/**
 * Servidor de referencia en memoria.
 *
 * Documenta el contrato que tiene que cumplir un backend real (en Laravel sería
 * `GET /changes?since=` y `POST /changes`): fusionar con la misma regla que el
 * cliente y devolver un cursor monótono con el que pedir solo lo nuevo.
 */
export class FakeServer {
  private docs = new Map<string, Doc>();
  /** Orden de llegada; el cursor es un índice sobre esta bitácora. */
  private log: string[] = [];

  receive(changes: Doc[]): void {
    for (const change of changes) {
      this.docs.set(change.id, mergeDocs(this.docs.get(change.id), change));
      this.log.push(change.id);
    }
  }

  changesSince(cursor: string | null): PullResult {
    const from = cursor ? Number(cursor) : 0;
    const ids = [...new Set(this.log.slice(from))];
    return {
      changes: ids.map((id) => this.docs.get(id)!).filter(Boolean),
      cursor: String(this.log.length),
    };
  }

  snapshot(): Doc[] {
    return [...this.docs.values()];
  }
}

/** Canal contra el servidor de referencia, con interruptor de red para el demo. */
export class FakeTransport implements Transport {
  online = true;

  constructor(private readonly server: FakeServer) {}

  async push(changes: Doc[]): Promise<void> {
    if (!this.online) throw new OfflineError();
    this.server.receive(changes);
  }

  async pull(since: string | null): Promise<PullResult> {
    if (!this.online) throw new OfflineError();
    return this.server.changesSince(since);
  }
}
