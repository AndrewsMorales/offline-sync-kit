/** Valor de un campo con el sello lógico de cuándo se escribió. */
export interface Field {
  value: unknown;
  /** Sello HLC codificado (ver `hlc.encode`). */
  ts: string;
}

/**
 * Documento sincronizable. Cada campo lleva su propio sello, así dos
 * dispositivos que editan campos distintos del mismo documento no se pisan.
 */
export interface Doc {
  id: string;
  fields: Record<string, Field>;
  /** Lápida: los borrados se propagan, no desaparecen sin más. */
  deleted?: { ts: string };
}

/** Cambio pendiente de enviar al servidor. */
export interface OutboxEntry {
  /** Identificador de la entrada, no del documento. */
  id: string;
  doc: Doc;
  attempts: number;
  /** Momento a partir del cual conviene reintentar. */
  nextAttemptAt: number;
  lastError?: string;
}

/** Almacenamiento local. La implementación en memoria vive en `storage/memory`. */
export interface Storage {
  getDoc(id: string): Promise<Doc | undefined>;
  listDocs(): Promise<Doc[]>;
  putDoc(doc: Doc): Promise<void>;

  getCursor(): Promise<string | null>;
  setCursor(cursor: string): Promise<void>;

  listOutbox(): Promise<OutboxEntry[]>;
  putOutbox(entry: OutboxEntry): Promise<void>;
  removeOutbox(id: string): Promise<void>;
}

export interface PullResult {
  changes: Doc[];
  cursor: string;
}

/**
 * Canal contra el servidor. El motor no sabe si por debajo hay HTTP, WebSocket
 * o un stub de pruebas: solo necesita empujar cambios y traer los ajenos.
 */
export interface Transport {
  push(changes: Doc[]): Promise<void>;
  pull(since: string | null): Promise<PullResult>;
}

export class OfflineError extends Error {
  constructor(message = 'Sin conexión') {
    super(message);
    this.name = 'OfflineError';
  }
}
