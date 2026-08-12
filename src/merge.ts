import type { Doc, Field } from './types';

/**
 * Fusiona dos versiones del mismo documento.
 *
 * La resolución es campo a campo: gana el sello más alto. Esto evita el caso
 * clásico de "último que sincroniza borra lo del otro" cuando dos dispositivos
 * editaron campos distintos estando sin conexión.
 *
 * El borrado es una lápida con su propio sello: si alguien edita un documento
 * después de que otro lo borró, la edición gana y el documento revive.
 */
export function mergeDocs(a: Doc | undefined, b: Doc | undefined): Doc {
  if (!a) return clone(b!);
  if (!b) return clone(a);
  if (a.id !== b.id) throw new Error(`No se pueden fusionar documentos distintos: ${a.id} / ${b.id}`);

  const fields: Record<string, Field> = {};
  const names = new Set([...Object.keys(a.fields), ...Object.keys(b.fields)]);

  for (const name of names) {
    const left = a.fields[name];
    const right = b.fields[name];
    if (!left) fields[name] = { ...right };
    else if (!right) fields[name] = { ...left };
    else fields[name] = right.ts > left.ts ? { ...right } : { ...left };
  }

  const deleted = latestTombstone(a, b);
  const merged: Doc = { id: a.id, fields };

  if (deleted) {
    // Una escritura posterior al borrado lo revoca.
    const newestField = Object.values(fields).reduce(
      (max, field) => (field.ts > max ? field.ts : max),
      '',
    );
    if (newestField <= deleted.ts) merged.deleted = { ...deleted };
  }

  return merged;
}

function latestTombstone(a: Doc, b: Doc): { ts: string } | undefined {
  if (a.deleted && b.deleted) return a.deleted.ts >= b.deleted.ts ? a.deleted : b.deleted;
  return a.deleted ?? b.deleted;
}

function clone(doc: Doc): Doc {
  return {
    id: doc.id,
    fields: Object.fromEntries(
      Object.entries(doc.fields).map(([name, field]) => [name, { ...field }]),
    ),
    ...(doc.deleted ? { deleted: { ...doc.deleted } } : {}),
  };
}

/** Vista plana del documento, sin sellos, para pintar en la interfaz. */
export function materialize<T extends Record<string, unknown>>(doc: Doc): T | undefined {
  if (doc.deleted) return undefined;
  const out: Record<string, unknown> = { id: doc.id };
  for (const [name, field] of Object.entries(doc.fields)) out[name] = field.value;
  return out as T;
}

/** ¿Hubo edición concurrente del mismo campo? Útil para avisar al usuario. */
export function conflictingFields(a: Doc, b: Doc): string[] {
  return Object.keys(a.fields).filter((name) => {
    const right = b.fields[name];
    if (!right) return false;
    const left = a.fields[name];
    return left.ts !== right.ts && left.value !== right.value;
  });
}
