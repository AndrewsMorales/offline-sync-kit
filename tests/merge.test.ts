import { describe, expect, it } from 'vitest';
import { conflictingFields, materialize, mergeDocs } from '../src/merge';
import type { Doc } from '../src/types';

const doc = (id: string, fields: Record<string, [unknown, string]>, deleted?: string): Doc => ({
  id,
  fields: Object.fromEntries(
    Object.entries(fields).map(([name, [value, ts]]) => [name, { value, ts }]),
  ),
  ...(deleted ? { deleted: { ts: deleted } } : {}),
});

describe('fusión de documentos', () => {
  it('conserva el valor con el sello más alto', () => {
    const a = doc('1', { nombre: ['viejo', '001'] });
    const b = doc('1', { nombre: ['nuevo', '002'] });
    expect(materialize(mergeDocs(a, b))).toEqual({ id: '1', nombre: 'nuevo' });
  });

  it('es conmutativa: el orden de fusión no cambia el resultado', () => {
    const a = doc('1', { nombre: ['a', '002'], precio: [10, '001'] });
    const b = doc('1', { nombre: ['b', '001'], precio: [20, '003'] });
    expect(mergeDocs(a, b)).toEqual(mergeDocs(b, a));
  });

  it('es idempotente: fusionar dos veces no cambia nada', () => {
    const a = doc('1', { nombre: ['a', '002'] });
    const b = doc('1', { nombre: ['b', '003'] });
    const once = mergeDocs(a, b);
    expect(mergeDocs(once, b)).toEqual(once);
  });

  it('no pierde ediciones concurrentes de campos distintos', () => {
    // El caso que rompe un "último que sincroniza gana" a nivel de documento.
    const enElMovil = doc('cliente-1', { telefono: ['300', '005'] });
    const enLaWeb = doc('cliente-1', { direccion: ['Calle 1', '004'] });

    expect(materialize(mergeDocs(enElMovil, enLaWeb))).toEqual({
      id: 'cliente-1',
      telefono: '300',
      direccion: 'Calle 1',
    });
  });

  it('propaga el borrado como lápida', () => {
    const vivo = doc('1', { nombre: ['a', '001'] });
    const borrado = doc('1', {}, '002');
    const merged = mergeDocs(vivo, borrado);

    expect(merged.deleted).toBeDefined();
    expect(materialize(merged)).toBeUndefined();
  });

  it('revive el documento si se edita después del borrado', () => {
    const borrado = doc('1', { nombre: ['a', '001'] }, '002');
    const editado = doc('1', { nombre: ['revivido', '003'] });
    const merged = mergeDocs(borrado, editado);

    expect(merged.deleted).toBeUndefined();
    expect(materialize(merged)).toEqual({ id: '1', nombre: 'revivido' });
  });

  it('mantiene el borrado si la edición es anterior', () => {
    const borrado = doc('1', {}, '005');
    const editadoAntes = doc('1', { nombre: ['a', '004'] });
    expect(mergeDocs(borrado, editadoAntes).deleted).toBeDefined();
  });

  it('acepta que falte uno de los dos lados', () => {
    const a = doc('1', { nombre: ['a', '001'] });
    expect(mergeDocs(a, undefined)).toEqual(a);
    expect(mergeDocs(undefined, a)).toEqual(a);
  });

  it('no devuelve la misma referencia: fusionar no muta la entrada', () => {
    const a = doc('1', { nombre: ['a', '001'] });
    const merged = mergeDocs(a, undefined);
    merged.fields.nombre.value = 'tocado';
    expect(a.fields.nombre.value).toBe('a');
  });

  it('se niega a fusionar documentos con identificadores distintos', () => {
    expect(() => mergeDocs(doc('1', {}), doc('2', {}))).toThrow(/distintos/);
  });

  it('señala los campos editados a la vez en los dos lados', () => {
    const a = doc('1', { nombre: ['a', '001'], precio: [10, '002'] });
    const b = doc('1', { nombre: ['b', '003'], precio: [10, '002'] });
    expect(conflictingFields(a, b)).toEqual(['nombre']);
  });
});
