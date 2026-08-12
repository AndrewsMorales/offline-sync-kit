# offline-sync-kit

Motor de sincronización **offline-first** en TypeScript, **sin dependencias en
producción**. Resuelve el problema que aparece siempre que una aplicación tiene
que funcionar sin conexión: dos dispositivos editan lo mismo estando aislados,
¿qué pasa cuando vuelven?

```bash
npm install
npm test          # 33 pruebas
npm run demo      # dos dispositivos lado a lado en el navegador
```

## Por qué existe

He construido aplicaciones donde el usuario trabaja en la calle sin señal: un
vendedor que toma pedidos y cobra en la tienda del cliente, un técnico que
registra una instalación en un sótano. El caso normal —guardar y ya— es fácil.
El difícil es este:

> El vendedor, sin señal, corrige el **teléfono** de una tienda.
> Al mismo tiempo el supervisor, desde la web, corrige la **dirección**.
> Cuando el móvil recupera la red, ¿quién gana?

Con la solución obvia (guardar el documento entero, el último que sincroniza
pisa al otro) se pierde una de las dos correcciones sin que nadie se entere.
Este paquete no la pierde.

## Cómo lo resuelve

### 1. Reloj lógico híbrido en lugar del reloj de pared

El reloj del móvil va desfasado. Ordenar por `updated_at` es apostar a que los
relojes coinciden, y no coinciden. El motor usa un **HLC** (Kulkarni et al.,
2014): avanza con el reloj de pared cuando este progresa y con un contador
cuando no, así el orden respeta la causalidad y sigue siendo legible.

```ts
let clock = hlc.create('movil-a', Date.now());
clock = hlc.tick(clock, Date.now());     // escritura local
clock = hlc.merge(clock, remoto, Date.now()); // al recibir del servidor
```

El sello se serializa de forma que **el orden alfabético es el orden causal**,
así se puede indexar y comparar en SQL sin deserializar nada.

### 2. Fusión campo a campo, no documento a documento

Cada campo lleva su propio sello. Al fusionar, gana el sello más alto **de cada
campo por separado**. El caso del teléfono y la dirección se resuelve solo.

```ts
mergeDocs(delMovil, deLaWeb)
// → { telefono: '300…', direccion: 'Cra 7…' }   los dos sobreviven
```

La fusión es **conmutativa, asociativa e idempotente**: el orden en que lleguen
los cambios no altera el resultado, y aplicar dos veces el mismo cambio no rompe
nada. Hay pruebas para las tres propiedades.

### 3. Los borrados son lápidas

Si borrar fuera "quitar la fila", el borrado se desharía solo en cuanto otro
dispositivo sincronizara su copia vieja. El borrado lleva sello, y una edición
posterior lo revoca: el documento revive, que es lo que el usuario espera cuando
alguien lo borró por error y otro lo siguió editando.

### 4. Cola de salida con reintentos

Las escrituras son locales e inmediatas; la interfaz nunca espera a la red. Lo
pendiente vive en una cola con dos decisiones que importan:

- **Un documento por entrada.** Cinco ediciones sin conexión al mismo documento
  suben como **una** petición, no cinco.
- **Espera exponencial con tope.** Un servidor caído no recibe una petición por
  segundo durante media hora.

## Uso

```ts
import { SyncEngine, MemoryStorage } from 'offline-sync-kit';

const engine = new SyncEngine({
  storage: new MemoryStorage(),   // cámbialo por IndexedDB o SQLite
  transport: miTransporteHttp,    // push(changes) / pull(since)
  node: idDelDispositivo,
});

await engine.put('cliente-1', { telefono: '3001112233' }); // local, inmediato
await engine.sync();                                        // cuando haya red

await engine.get('cliente-1');   // { id, telefono, … }
await engine.pending();          // cuántos cambios faltan por subir
```

## Contrato del servidor

El motor no sabe qué hay al otro lado. Solo necesita dos operaciones, que en
Laravel serían dos rutas:

| Operación | Petición | Respuesta |
|---|---|---|
| `pull` | `GET /changes?since=<cursor>` | `{ changes: Doc[], cursor: string }` |
| `push` | `POST /changes` con `Doc[]` | `204` |

El servidor tiene que **fusionar con la misma regla que el cliente** (por eso
`mergeDocs` está en el paquete, para poder portarla) y devolver un cursor
monótono con el que pedir solo lo nuevo. `src/server.ts` es una implementación
de referencia en memoria que sirve de especificación ejecutable.

## Estructura

```
src/
├── hlc.ts            reloj lógico híbrido
├── merge.ts          fusión campo a campo y lápidas
├── outbox.ts         cola de salida con reintentos exponenciales
├── engine.ts         el motor: escribir, leer, sincronizar
├── server.ts         servidor de referencia + transporte de pruebas
├── types.ts          contratos (Storage, Transport, Doc)
└── storage/memory.ts almacenamiento en memoria
tests/                33 pruebas, 95 % de cobertura
demo/                 dos dispositivos en el navegador, con interruptor de red
```

## Lo que no hace

Conviene decirlo: esto no es un CRDT completo. La fusión es **último en escribir
gana, por campo**, que es lo correcto para fichas de negocio (un cliente, un
pedido, una visita) y lo equivocado para texto colaborativo —ahí se necesita un
CRDT de secuencia tipo Yjs—. Tampoco hace autenticación, particionado por
inquilino ni compresión del histórico: son decisiones del backend.

---

Escrito por [Andrés David Morales Castro](https://github.com/AndrewsMorales) ·
[portafolio](https://portafolio-andres-morales.vercel.app) · MIT
