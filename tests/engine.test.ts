import { beforeEach, describe, expect, it } from 'vitest';
import { SyncEngine } from '../src/engine';
import { FakeServer, FakeTransport } from '../src/server';
import { MemoryStorage } from '../src/storage/memory';
import { OfflineError, type Doc, type PullResult, type Transport } from '../src/types';

interface Device {
  engine: SyncEngine;
  transport: FakeTransport;
}

/** Reloj controlado: las pruebas avanzan el tiempo, no lo esperan. */
function makeClock(start = 1_000_000) {
  let value = start;
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms;
    },
  };
}

function makeDevice(server: FakeServer, node: string, now: () => number): Device {
  const transport = new FakeTransport(server);
  return {
    transport,
    engine: new SyncEngine({ storage: new MemoryStorage(), transport, node, now }),
  };
}

describe('SyncEngine', () => {
  let server: FakeServer;
  let clock: ReturnType<typeof makeClock>;
  let a: Device;
  let b: Device;

  beforeEach(() => {
    server = new FakeServer();
    clock = makeClock();
    a = makeDevice(server, 'movil-a', clock.now);
    b = makeDevice(server, 'web-b', clock.now);
  });

  it('escribe en local sin tocar la red', async () => {
    a.transport.online = false;
    await a.engine.put('p1', { nombre: 'Arroz', precio: 4500 });

    expect(await a.engine.get('p1')).toEqual({ id: 'p1', nombre: 'Arroz', precio: 4500 });
    expect(await a.engine.pending()).toBe(1);
  });

  it('propaga un cambio de un dispositivo a otro', async () => {
    await a.engine.put('p1', { nombre: 'Arroz' });
    await a.engine.sync();
    await b.engine.sync();

    expect(await b.engine.get('p1')).toEqual({ id: 'p1', nombre: 'Arroz' });
  });

  it('acumula los cambios hechos sin conexión y los sube al volver', async () => {
    a.transport.online = false;
    await a.engine.put('p1', { nombre: 'Arroz' });
    await a.engine.put('p2', { nombre: 'Panela' });

    const sinRed = await a.engine.sync();
    expect(sinRed.offline).toBe(true);
    expect(sinRed.pushed).toBe(0);
    expect(await a.engine.pending()).toBe(2);

    a.transport.online = true;
    clock.advance(60_000);
    const conRed = await a.engine.sync();

    expect(conRed.pushed).toBe(2);
    expect(await a.engine.pending()).toBe(0);

    await b.engine.sync();
    expect(await b.engine.list()).toHaveLength(2);
  });

  it('no sube cinco veces el mismo documento editado cinco veces sin conexión', async () => {
    a.transport.online = false;
    for (let i = 0; i < 5; i += 1) await a.engine.put('p1', { nombre: `v${i}` });

    expect(await a.engine.pending()).toBe(1);

    a.transport.online = true;
    const report = await a.engine.sync();
    expect(report.pushed).toBe(1);
    expect(await b.engine.sync().then(() => b.engine.get('p1'))).toEqual({
      id: 'p1',
      nombre: 'v4',
    });
  });

  it('converge cuando los dos editan campos distintos sin conexión', async () => {
    await a.engine.put('c1', { nombre: 'Tienda El Sol' });
    await a.engine.sync();
    await b.engine.sync();

    a.transport.online = false;
    b.transport.online = false;
    await a.engine.put('c1', { telefono: '3001112233' });
    clock.advance(1000);
    await b.engine.put('c1', { direccion: 'Cra 7 #12-34' });

    a.transport.online = true;
    b.transport.online = true;
    await a.engine.sync();
    await b.engine.sync();
    await a.engine.sync();

    const esperado = {
      id: 'c1',
      nombre: 'Tienda El Sol',
      telefono: '3001112233',
      direccion: 'Cra 7 #12-34',
    };
    expect(await a.engine.get('c1')).toEqual(esperado);
    expect(await b.engine.get('c1')).toEqual(esperado);
  });

  it('resuelve el mismo campo a favor de la escritura más reciente', async () => {
    await a.engine.put('c1', { estado: 'pendiente' });
    await a.engine.sync();
    await b.engine.sync();

    a.transport.online = false;
    b.transport.online = false;
    await a.engine.put('c1', { estado: 'visitado' });
    clock.advance(5000);
    await b.engine.put('c1', { estado: 'cerrado' });

    a.transport.online = true;
    b.transport.online = true;
    await a.engine.sync();
    await b.engine.sync();
    await a.engine.sync();

    expect(await a.engine.get('c1')).toEqual({ id: 'c1', estado: 'cerrado' });
    expect(await b.engine.get('c1')).toEqual({ id: 'c1', estado: 'cerrado' });
  });

  it('propaga los borrados', async () => {
    await a.engine.put('p1', { nombre: 'Arroz' });
    await a.engine.sync();
    await b.engine.sync();
    expect(await b.engine.list()).toHaveLength(1);

    await a.engine.remove('p1');
    await a.engine.sync();
    await b.engine.sync();

    expect(await b.engine.get('p1')).toBeUndefined();
    expect(await b.engine.list()).toHaveLength(0);
  });

  it('deja converger a tres dispositivos en cualquier orden', async () => {
    const c = makeDevice(server, 'tablet-c', clock.now);
    const devices = [a, b, c];

    await a.engine.put('r1', { titulo: 'Ruta norte' });
    clock.advance(10);
    await b.engine.put('r1', { vendedor: 'Laura' });
    clock.advance(10);
    await c.engine.put('r1', { visitas: 12 });

    // Dos rondas bastan para que todos vean todo.
    for (let round = 0; round < 2; round += 1) {
      for (const device of devices) await device.engine.sync();
    }

    const vistas = await Promise.all(devices.map((device) => device.engine.get('r1')));
    expect(vistas[0]).toEqual({ id: 'r1', titulo: 'Ruta norte', vendedor: 'Laura', visitas: 12 });
    expect(vistas[1]).toEqual(vistas[0]);
    expect(vistas[2]).toEqual(vistas[0]);
  });

  it('solo pide lo nuevo: el cursor avanza', async () => {
    await a.engine.put('p1', { nombre: 'Arroz' });
    await a.engine.sync();

    const primera = await b.engine.sync();
    expect(primera.pulled).toBe(1);

    const segunda = await b.engine.sync();
    expect(segunda.pulled).toBe(0);
  });

  it('reintenta con espera creciente y no martillea el servidor', async () => {
    const intentos: number[] = [];
    const transport: Transport = {
      async push() {
        intentos.push(clock.now());
        throw new OfflineError();
      },
      async pull(): Promise<PullResult> {
        throw new OfflineError();
      },
    };
    const engine = new SyncEngine({
      storage: new MemoryStorage(),
      transport,
      node: 'flaky',
      now: clock.now,
      backoff: { baseMs: 1000, maxMs: 8000 },
    });

    await engine.put('p1', { nombre: 'Arroz' });

    await engine.sync();
    expect(intentos).toHaveLength(1);

    // Todavía no toca: la entrada está en espera.
    await engine.sync();
    expect(intentos).toHaveLength(1);

    clock.advance(1000);
    await engine.sync();
    expect(intentos).toHaveLength(2);

    // El segundo fallo duplica la espera.
    clock.advance(1000);
    await engine.sync();
    expect(intentos).toHaveLength(2);

    clock.advance(1000);
    await engine.sync();
    expect(intentos).toHaveLength(3);
  });

  it('abandona una entrada tras agotar los intentos, sin bloquear el resto', async () => {
    const transport: Transport = {
      async push() {
        throw new OfflineError();
      },
      async pull(): Promise<PullResult> {
        throw new OfflineError();
      },
    };
    const engine = new SyncEngine({
      storage: new MemoryStorage(),
      transport,
      node: 'flaky',
      now: clock.now,
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 3 },
    });

    await engine.put('p1', { nombre: 'Arroz' });
    for (let i = 0; i < 5; i += 1) {
      clock.advance(10);
      await engine.sync();
    }

    // Sigue en la cola, marcada como atascada, pero ya no se reintenta sola.
    expect(await engine.pending()).toBe(1);
    expect(await engine.get('p1')).toEqual({ id: 'p1', nombre: 'Arroz' });
  });

  it('no duplica el envío si se sincroniza dos veces a la vez', async () => {
    let envios = 0;
    const transport: Transport = {
      async push(changes: Doc[]) {
        envios += changes.length;
        server.receive(changes);
      },
      async pull(since) {
        return server.changesSince(since);
      },
    };
    const engine = new SyncEngine({
      storage: new MemoryStorage(),
      transport,
      node: 'doble',
      now: clock.now,
    });

    await engine.put('p1', { nombre: 'Arroz' });
    await Promise.all([engine.sync(), engine.sync(), engine.sync()]);

    expect(envios).toBe(1);
  });

  it('adelanta su reloj con los sellos que recibe', async () => {
    const futuro = makeClock(1_000_000 + 30_000);
    const c = makeDevice(server, 'adelantado', futuro.now);

    await c.engine.put('p1', { nombre: 'Arroz' });
    await c.engine.sync();
    await b.engine.sync();

    // b tiene el reloj atrasado; si no absorbiera el sello, su próxima escritura
    // quedaría "antes" que la de c y se perdería al fusionar.
    await b.engine.put('p1', { nombre: 'Arroz integral' });
    await b.engine.sync();
    await c.engine.sync();

    expect(await c.engine.get('p1')).toEqual({ id: 'p1', nombre: 'Arroz integral' });
  });
});
