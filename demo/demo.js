import { FakeServer, FakeTransport, MemoryStorage, SyncEngine } from '../src/index.ts';

/** Ficha única sobre la que trabajan los dos dispositivos. */
const DOC_ID = 'cliente-1';

const server = new FakeServer();

/** Crea un dispositivo y lo cablea a su panel del DOM. */
function setupDevice(name, node) {
  const panel = document.querySelector(`[data-device="${name}"]`);
  const transport = new FakeTransport(server);
  const engine = new SyncEngine({
    storage: new MemoryStorage(),
    transport,
    node,
  });

  const el = {
    panel,
    form: panel.querySelector('[data-role="form"]'),
    online: panel.querySelector('[data-role="online"]'),
    onlineLabel: panel.querySelector('[data-role="online-label"]'),
    pending: panel.querySelector('[data-role="pending"]'),
    doc: panel.querySelector('[data-role="doc"]'),
    sync: panel.querySelector('[data-role="sync"]'),
    log: panel.querySelector('[data-role="log"]'),
  };

  const device = { engine, transport, el };

  el.online.addEventListener('change', () => {
    transport.online = el.online.checked;
    el.onlineLabel.textContent = transport.online ? 'En línea' : 'Sin conexión';
    panel.classList.toggle('is-offline', !transport.online);
  });

  el.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(el.form);
    const patch = {};
    for (const [key, value] of data.entries()) {
      if (String(value).trim() !== '') patch[key] = value;
    }
    if (Object.keys(patch).length === 0) return;

    await engine.put(DOC_ID, patch);
    log(device, `Guardado en local: ${Object.keys(patch).join(', ')}`);
    await renderAll();
  });

  el.sync.addEventListener('click', async () => {
    const report = await engine.sync();
    log(
      device,
      report.offline
        ? 'Sin conexión: los cambios quedan en la cola'
        : `Subidos ${report.pushed} · recibidos ${report.pulled}`,
    );
    await renderAll();
  });

  return device;
}

function log(device, message) {
  device.el.log.textContent = message;
}

/** Ordena las claves para que dos paneles convergidos se vean idénticos. */
function pretty(object) {
  const sorted = Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify(sorted, null, 2);
}

async function renderDevice(device) {
  const doc = await device.engine.get(DOC_ID);
  device.el.doc.textContent = doc ? pretty(doc) : '— sin datos —';
  device.el.pending.textContent = String(await device.engine.pending());
}

function renderServer() {
  const [doc] = server.snapshot();
  const target = document.querySelector('[data-role="server"]');
  if (!doc) {
    target.textContent = '— sin datos —';
    return;
  }
  const plain = { id: doc.id };
  for (const [name, field] of Object.entries(doc.fields)) plain[name] = field.value;
  target.textContent = pretty(plain);
}

const devices = [setupDevice('a', 'movil-a'), setupDevice('b', 'web-b')];

async function renderAll() {
  await Promise.all(devices.map(renderDevice));
  renderServer();
}

document.querySelector('[data-role="sync-all"]').addEventListener('click', async () => {
  // Dos rondas: la primera sube, la segunda reparte lo que subió el otro.
  for (let round = 0; round < 2; round += 1) {
    for (const device of devices) await device.engine.sync();
  }
  devices.forEach((device) => log(device, 'Sincronizado'));
  await renderAll();
});

document.querySelector('[data-role="reset"]').addEventListener('click', () => {
  window.location.reload();
});

await renderAll();
