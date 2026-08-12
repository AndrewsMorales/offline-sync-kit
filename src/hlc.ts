/**
 * Reloj lógico híbrido (Hybrid Logical Clock).
 *
 * El problema: dos dispositivos sin conexión escriben el mismo campo. Para
 * decidir cuál gana no sirve el reloj de pared —van desfasados, y uno puede ir
 * atrasado varios minutos— ni un contador puro, porque pierde la noción de
 * "cuándo". El HLC combina los dos: usa el reloj de pared cuando avanza y un
 * contador cuando no, así el orden respeta la causalidad y sigue siendo legible.
 *
 * Referencia: Kulkarni et al., "Logical Physical Clocks" (2014).
 */

export interface Hlc {
  /** Milisegundos del reloj de pared. */
  wall: number;
  /** Desempata escrituras dentro del mismo milisegundo. */
  counter: number;
  /** Identificador del dispositivo; desempata de forma determinista. */
  node: string;
}

/** Margen tolerado de desfase entre relojes antes de considerarlo un error. */
export const MAX_DRIFT_MS = 60_000;

export class ClockDriftError extends Error {
  constructor(driftMs: number) {
    super(`Reloj remoto adelantado ${driftMs} ms respecto al local`);
    this.name = 'ClockDriftError';
  }
}

export function create(node: string, wall = 0): Hlc {
  return { wall, counter: 0, node };
}

/** Sella una escritura local. */
export function tick(local: Hlc, wallNow: number): Hlc {
  if (wallNow > local.wall) return { wall: wallNow, counter: 0, node: local.node };
  return { wall: local.wall, counter: local.counter + 1, node: local.node };
}

/** Incorpora un sello recibido de otro dispositivo. */
export function merge(local: Hlc, remote: Hlc, wallNow: number): Hlc {
  if (remote.wall - wallNow > MAX_DRIFT_MS) {
    throw new ClockDriftError(remote.wall - wallNow);
  }

  const wall = Math.max(local.wall, remote.wall, wallNow);

  let counter: number;
  if (wall === local.wall && wall === remote.wall) {
    counter = Math.max(local.counter, remote.counter) + 1;
  } else if (wall === local.wall) {
    counter = local.counter + 1;
  } else if (wall === remote.wall) {
    counter = remote.counter + 1;
  } else {
    counter = 0;
  }

  return { wall, counter, node: local.node };
}

/** Orden total: negativo si `a` precede a `b`. */
export function compare(a: Hlc, b: Hlc): number {
  if (a.wall !== b.wall) return a.wall - b.wall;
  if (a.counter !== b.counter) return a.counter - b.counter;
  return a.node < b.node ? -1 : a.node > b.node ? 1 : 0;
}

/**
 * Serializa a una cadena cuyo orden alfabético coincide con el orden causal.
 * Así se puede indexar y comparar en la base de datos sin deserializar.
 */
export function encode(hlc: Hlc): string {
  return `${hlc.wall.toString().padStart(15, '0')}:${hlc.counter
    .toString()
    .padStart(5, '0')}:${hlc.node}`;
}

export function decode(value: string): Hlc {
  const [wall, counter, ...node] = value.split(':');
  return { wall: Number(wall), counter: Number(counter), node: node.join(':') };
}
