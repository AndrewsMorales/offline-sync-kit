import { describe, expect, it } from 'vitest';
import * as hlc from '../src/hlc';

describe('reloj lógico híbrido', () => {
  it('avanza con el reloj de pared cuando este progresa', () => {
    const a = hlc.create('n1', 1000);
    const b = hlc.tick(a, 2000);
    expect(b.wall).toBe(2000);
    expect(b.counter).toBe(0);
  });

  it('usa el contador cuando el reloj de pared no se mueve', () => {
    let clock = hlc.create('n1', 1000);
    clock = hlc.tick(clock, 1000);
    clock = hlc.tick(clock, 1000);
    expect(clock.wall).toBe(1000);
    expect(clock.counter).toBe(2);
  });

  it('no retrocede aunque el reloj del sistema lo haga', () => {
    const a = hlc.tick(hlc.create('n1', 5000), 5000);
    const b = hlc.tick(a, 1000);
    expect(b.wall).toBe(5000);
    expect(hlc.compare(a, b)).toBeLessThan(0);
  });

  it('adelanta el reloj local al recibir un sello posterior', () => {
    const local = hlc.create('n1', 1000);
    const remote = hlc.create('n2', 9000);
    const merged = hlc.merge(local, remote, 1000);
    expect(merged.wall).toBe(9000);
    expect(merged.node).toBe('n1');
  });

  it('desempata con el contador cuando coincide el reloj de pared', () => {
    const local = { wall: 1000, counter: 3, node: 'n1' };
    const remote = { wall: 1000, counter: 7, node: 'n2' };
    expect(hlc.merge(local, remote, 1000).counter).toBe(8);
  });

  it('rechaza un reloj remoto absurdamente adelantado', () => {
    const local = hlc.create('n1', 1000);
    const remote = hlc.create('n2', 1000 + hlc.MAX_DRIFT_MS + 1);
    expect(() => hlc.merge(local, remote, 1000)).toThrow(hlc.ClockDriftError);
  });

  it('ordena de forma total y determinista', () => {
    const a = { wall: 1, counter: 0, node: 'a' };
    const b = { wall: 1, counter: 0, node: 'b' };
    expect(hlc.compare(a, b)).toBeLessThan(0);
    expect(hlc.compare(b, a)).toBeGreaterThan(0);
    expect(hlc.compare(a, { ...a })).toBe(0);
  });

  it('serializa de modo que el orden alfabético es el orden causal', () => {
    const stamps = [
      { wall: 2, counter: 0, node: 'a' },
      { wall: 1, counter: 10, node: 'a' },
      { wall: 1, counter: 2, node: 'b' },
      { wall: 1, counter: 2, node: 'a' },
    ];

    const byCompare = [...stamps].sort(hlc.compare).map(hlc.encode);
    const byString = [...stamps].map(hlc.encode).sort();

    expect(byString).toEqual(byCompare);
  });

  it('sobrevive a la ida y vuelta de serialización', () => {
    const original = { wall: 1739812345678, counter: 42, node: 'tablet-de-ruta' };
    expect(hlc.decode(hlc.encode(original))).toEqual(original);
  });
});
