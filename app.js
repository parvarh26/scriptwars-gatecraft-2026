import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  GATE_DEFS,
  addWireToCircuit,
  clamp,
  createPresetCircuit,
  deleteGateFromCircuit,
  getPinPosition,
  normalizeImportedCircuit,
  snapToGrid,
  stepSimulation,
} from './circuit-engine.js';

const STORAGE_KEY = 'gatecraft.circuit.v1';
const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_TIMING_SAMPLES = 48;

const els = {
  playPauseBtn: document.getElementById('playPauseBtn'),
  stepBtn: document.getElementById('stepBtn'),
  tickSpeedSlider: document.getElementById('tickSpeedSlider'),
  tickSpeedLabel: document.getElementById('tickSpeedLabel'),
  tickCounterPill: document.getElementById('tickCounterPill'),
  addButtons: Array.from(document.querySelectorAll('.add-btn')),
  presetButtons: Array.from(document.querySelectorAll('.preset-btn')),
  exportJsonBtn: document.getElementById('exportJsonBtn'),
  importJsonBtn: document.getElementById('importJsonBtn'),
  importFileInput: document.getElementById('importFileInput'),
  clearBoardBtn: document.getElementById('clearBoardBtn'),
  graphStatsText: document.getElementById('graphStatsText'),
  statusBanner: document.getElementById('statusBanner'),
  circuitBoard: document.getElementById('circuitBoard'),
  wireLayer: document.getElementById('wireLayer'),
  wiresGroup: document.getElementById('wiresGroup'),
  draftWire: document.getElementById('draftWire'),
  gatesLayer: document.getElementById('gatesLayer'),
  timingCanvas: document.getElementById('timingCanvas'),
};

const timingCtx = els.timingCanvas.getContext('2d');

function loadInitialCircuit() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return normalizeImportedCircuit(JSON.parse(raw));
    }
  } catch {
    // Fall back to default preset cleanly if storage is empty or corrupted.
  }
  return createPresetCircuit('sr-latch');
}

const state = {
  circuit: loadInitialCircuit(),
  isPlaying: true,
  ticksPerSec: 4,
  simTimer: null,
  pendingWire: null,
  drag: null,
  placeStep: 0,
  timingHistory: new Map(), // gateId -> number[]
  gateEls: new Map(), // gateId -> { node, ledBulb?, toggleBtn?, inPins: [], outPins: [] }
  wireEls: new Map(), // wireId -> { group, pathEl }
};

function setStatus(text, isError = false) {
  els.statusBanner.textContent = text;
  els.statusBanner.classList.toggle('is-error', isError);
}

function persistCircuit() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state.circuit));
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

function bezierPath(x1, y1, x2, y2) {
  const dx = Math.max(40, Math.abs(x2 - x1) * 0.55);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function cancelPendingWire() {
  state.pendingWire = null;
  els.draftWire.setAttribute('hidden', '');
  els.draftWire.setAttribute('d', '');
  for (const entry of state.gateEls.values()) {
    for (const p of entry.outPins) p.classList.remove('is-armed');
  }
}

function boardCoordsFromEvent(event) {
  const rect = els.circuitBoard.getBoundingClientRect();
  return {
    x: clamp(event.clientX - rect.left, 0, BOARD_WIDTH),
    y: clamp(event.clientY - rect.top, 0, BOARD_HEIGHT),
  };
}

function renderAllWires() {
  els.wiresGroup.textContent = '';
  state.wireEls.clear();

  const gateMap = new Map(state.circuit.gates.map((g) => [g.id, g]));
  for (const wire of state.circuit.wires) {
    const src = gateMap.get(wire.fromGateId);
    const dst = gateMap.get(wire.toGateId);
    if (!src || !dst) continue;

    const p1 = getPinPosition(src, 'out', wire.fromPin);
    const p2 = getPinPosition(dst, 'in', wire.toPin);
    const d = bezierPath(p1.x, p1.y, p2.x, p2.y);

    const g = document.createElementNS(SVG_NS, 'g');
    g.dataset.wireId = String(wire.id);

    const hitPath = document.createElementNS(SVG_NS, 'path');
    hitPath.setAttribute('class', 'wire-hit');
    hitPath.setAttribute('d', d);

    const visPath = document.createElementNS(SVG_NS, 'path');
    visPath.setAttribute('class', `wire-path ${wire.signal ? 'is-high' : ''}`);
    visPath.setAttribute('d', d);

    hitPath.addEventListener('click', (event) => {
      event.stopPropagation();
      state.circuit.wires = state.circuit.wires.filter((w) => w.id !== wire.id);
      renderAllWires();
      updateSignalVisuals();
      updateStats();
      persistCircuit();
      setStatus(`Wire #${wire.id} deleted.`);
    });

    g.append(hitPath, visPath);
    els.wiresGroup.appendChild(g);
    state.wireEls.set(wire.id, { group: g, hitPath, visPath });
  }
}

function refreshWirePositions() {
  const gateMap = new Map(state.circuit.gates.map((g) => [g.id, g]));
  for (const wire of state.circuit.wires) {
    const entry = state.wireEls.get(wire.id);
    if (!entry) continue;
    const src = gateMap.get(wire.fromGateId);
    const dst = gateMap.get(wire.toGateId);
    if (!src || !dst) continue;
    const p1 = getPinPosition(src, 'out', wire.fromPin);
    const p2 = getPinPosition(dst, 'in', wire.toPin);
    const d = bezierPath(p1.x, p1.y, p2.x, p2.y);
    entry.hitPath.setAttribute('d', d);
    entry.visPath.setAttribute('d', d);
  }
}

function deleteGate(gateId) {
  if (state.pendingWire?.gateId === gateId) {
    cancelPendingWire();
  }
  const { removedWires } = deleteGateFromCircuit(state.circuit, gateId);
  state.timingHistory.delete(gateId);
  renderAllGates();
  renderAllWires();
  updateSignalVisuals();
  drawTimingDiagram();
  updateStats();
  persistCircuit();
  setStatus(`Deleted gate #${gateId} and ${removedWires} attached wire(s).`);
}

function createGateDOM(gate) {
  const def = GATE_DEFS[gate.type];
  const node = document.createElement('div');
  node.className = 'gate-node';
  node.dataset.gateId = String(gate.id);
  node.style.left = `${gate.x}px`;
  node.style.top = `${gate.y}px`;
  node.style.width = `${def.width}px`;
  node.style.height = `${def.height}px`;

  const topRow = document.createElement('div');
  topRow.className = 'gate-top';

  const title = document.createElement('span');
  title.className = 'gate-title';
  title.textContent = `${gate.label} #${gate.id}`;

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'gate-del';
  delBtn.textContent = 'x';
  delBtn.setAttribute('aria-label', `Delete gate ${gate.id}`);
  delBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
  delBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    deleteGate(gate.id);
  });

  topRow.append(title, delBtn);
  node.appendChild(topRow);

  let toggleBtn = null;
  let ledBulb = null;

  if (gate.type === 'INPUT') {
    toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'toggle-pill';
    toggleBtn.textContent = gate.value ? 'HIGH (1)' : 'LOW (0)';
    toggleBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      gate.value = gate.value ? 0 : 1;
      gate.outputVal = gate.value;
      updateSignalVisuals();
      persistCircuit();
    });
    node.appendChild(toggleBtn);
  } else if (gate.type === 'LED') {
    ledBulb = document.createElement('div');
    ledBulb.className = 'led-bulb';
    ledBulb.textContent = gate.value ? '1' : '0';
    node.appendChild(ledBulb);
  } else {
    const badge = document.createElement('div');
    badge.className = 'gate-type-badge';
    badge.textContent = gate.type === 'CLOCK' ? 'CLK' : gate.type;
    node.appendChild(badge);
  }

  const inPins = [];
  for (let i = 0; i < def.inputs; i++) {
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'pin pin-in';
    pin.dataset.pinKind = 'in';
    pin.dataset.pinIndex = String(i);
    pin.setAttribute('aria-label', `Input pin ${i + 1} of gate ${gate.id}`);
    const step = def.height / (def.inputs + 1);
    pin.style.left = '0px';
    pin.style.top = `${step * (i + 1)}px`;

    pin.addEventListener('pointerdown', (e) => e.stopPropagation());
    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!state.pendingWire) {
        setStatus('Click an Output pin (right side) first, then click an Input pin (left side).');
        return;
      }
      const wire = addWireToCircuit(state.circuit, {
        fromGateId: state.pendingWire.gateId,
        fromPin: state.pendingWire.pinIndex,
        toGateId: gate.id,
        toPin: i,
      });
      cancelPendingWire();
      if (wire) {
        renderAllWires();
        updateSignalVisuals();
        updateStats();
        persistCircuit();
        setStatus(`Connected gate #${wire.fromGateId} -> gate #${wire.toGateId} (in ${i + 1}).`);
      }
    });
    node.appendChild(pin);
    inPins.push(pin);
  }

  const outPins = [];
  for (let i = 0; i < def.outputs; i++) {
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'pin pin-out';
    pin.dataset.pinKind = 'out';
    pin.dataset.pinIndex = String(i);
    pin.setAttribute('aria-label', `Output pin of gate ${gate.id}`);
    pin.style.left = `${def.width}px`;
    pin.style.top = `${def.height / 2}px`;

    pin.addEventListener('pointerdown', (e) => e.stopPropagation());
    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      cancelPendingWire();
      state.pendingWire = { gateId: gate.id, pinIndex: i };
      pin.classList.add('is-armed');
      const p1 = getPinPosition(gate, 'out', i);
      els.draftWire.removeAttribute('hidden');
      els.draftWire.setAttribute('d', bezierPath(p1.x, p1.y, p1.x + 20, p1.y));
      setStatus(`Wiring from gate #${gate.id} output - click any Input pin or Esc to cancel.`);
    });
    node.appendChild(pin);
    outPins.push(pin);
  }

  node.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    const pt = boardCoordsFromEvent(event);
    state.drag = {
      gate,
      node,
      offsetX: pt.x - gate.x,
      offsetY: pt.y - gate.y,
    };
  });

  return { node, toggleBtn, ledBulb, inPins, outPins };
}

function renderAllGates() {
  els.gatesLayer.textContent = '';
  state.gateEls.clear();
  const frag = document.createDocumentFragment();
  for (const gate of state.circuit.gates) {
    const entry = createGateDOM(gate);
    state.gateEls.set(gate.id, entry);
    frag.appendChild(entry.node);
  }
  els.gatesLayer.appendChild(frag);
}

function updateSignalVisuals() {
  for (const gate of state.circuit.gates) {
    const entry = state.gateEls.get(gate.id);
    if (!entry) continue;

    const isOutHigh = Boolean(gate.outputVal);
    for (const p of entry.outPins) {
      p.classList.toggle('is-high', isOutHigh);
    }
    entry.inPins.forEach((pin, idx) => {
      const val = gate.inputVals?.[idx] ?? 0;
      pin.classList.toggle('is-high', Boolean(val));
    });

    if (entry.toggleBtn) {
      entry.toggleBtn.classList.toggle('is-high', Boolean(gate.value));
      entry.toggleBtn.textContent = gate.value ? 'HIGH (1)' : 'LOW (0)';
    }
    if (entry.ledBulb) {
      const ledHigh = Boolean(gate.value);
      entry.ledBulb.classList.toggle('is-high', ledHigh);
      entry.ledBulb.textContent = ledHigh ? '1' : '0';
      entry.node.classList.toggle('is-led-high', ledHigh);
    }
  }

  for (const wire of state.circuit.wires) {
    const entry = state.wireEls.get(wire.id);
    if (entry) {
      entry.visPath.classList.toggle('is-high', Boolean(wire.signal));
    }
  }

  els.tickCounterPill.textContent = `Tick: ${state.circuit.tickCount}`;
}

function updateStats() {
  els.graphStatsText.textContent = `Gates: ${state.circuit.gates.length} | Wires: ${state.circuit.wires.length} | Next ID: ${state.circuit.nextGateId}`;
}

function recordTimingSample() {
  const tracked = state.circuit.gates.filter(
    (g) => g.type === 'LED' || g.type === 'CLOCK' || g.type === 'INPUT',
  );
  const trackedIds = new Set(tracked.map((g) => g.id));
  for (const id of Array.from(state.timingHistory.keys())) {
    if (!trackedIds.has(id)) state.timingHistory.delete(id);
  }
  for (const gate of tracked.slice(0, 4)) {
    let arr = state.timingHistory.get(gate.id);
    if (!arr) {
      arr = [];
      state.timingHistory.set(gate.id, arr);
    }
    arr.push(gate.type === 'LED' ? (gate.value ? 1 : 0) : gate.outputVal ? 1 : 0);
    if (arr.length > MAX_TIMING_SAMPLES) arr.shift();
  }
}

function drawTimingDiagram() {
  if (!timingCtx) return;
  const cssW = Math.max(280, Math.round(els.timingCanvas.clientWidth || 940));
  if (els.timingCanvas.width !== cssW) {
    els.timingCanvas.width = cssW;
  }
  const w = els.timingCanvas.width;
  const h = els.timingCanvas.height;
  timingCtx.clearRect(0, 0, w, h);

  const tracked = state.circuit.gates
    .filter((g) => g.type === 'LED' || g.type === 'CLOCK' || g.type === 'INPUT')
    .slice(0, 4);

  if (tracked.length === 0) {
    timingCtx.fillStyle = '#64748b';
    timingCtx.font = '12px ui-monospace, monospace';
    timingCtx.fillText('Place Input, Clock, or LED nodes to record square waves.', 14, 58);
    return;
  }

  const labelPad = 92;
  const rowH = Math.floor(h / tracked.length);

  tracked.forEach((gate, rowIdx) => {
    const samples = state.timingHistory.get(gate.id) || [];
    const yBase = rowIdx * rowH;
    const highY = yBase + 6;
    const lowY = yBase + rowH - 6;

    timingCtx.fillStyle = '#94a3b8';
    timingCtx.font = '11px ui-monospace, monospace';
    timingCtx.fillText(`${gate.label}#${gate.id}`, 8, yBase + Math.round(rowH * 0.62));

    if (samples.length === 0) return;
    const stepW = (w - labelPad - 12) / MAX_TIMING_SAMPLES;

    timingCtx.lineWidth = 2;
    for (let i = 0; i < samples.length; i++) {
      const val = samples[i];
      const x = labelPad + i * stepW;
      const y = val ? highY : lowY;

      if (i > 0) {
        const prevY = samples[i - 1] ? highY : lowY;
        if (prevY !== y) {
          timingCtx.strokeStyle = '#64748b';
          timingCtx.beginPath();
          timingCtx.moveTo(x, prevY);
          timingCtx.lineTo(x, y);
          timingCtx.stroke();
        }
      }

      timingCtx.strokeStyle = val ? '#22c55e' : '#64748b';
      timingCtx.beginPath();
      timingCtx.moveTo(x, y);
      timingCtx.lineTo(x + stepW, y);
      timingCtx.stroke();
    }
  });
}

function runTick() {
  stepSimulation(state.circuit);
  recordTimingSample();
  updateSignalVisuals();
  drawTimingDiagram();
  persistCircuit();
}

function restartTimer() {
  if (state.simTimer !== null) {
    window.clearInterval(state.simTimer);
    state.simTimer = null;
  }
  if (state.isPlaying) {
    const ms = Math.max(40, Math.round(1000 / state.ticksPerSec));
    state.simTimer = window.setInterval(runTick, ms);
  }
}

function addComponent(type) {
  const def = GATE_DEFS[type];
  if (!def) return;
  const col = state.placeStep % 5;
  const row = Math.floor(state.placeStep / 5) % 4;
  state.placeStep += 1;

  const gate = {
    id: state.circuit.nextGateId++,
    type,
    label: def.label,
    x: snapToGrid(clamp(160 + col * 140, 20, BOARD_WIDTH - def.width)),
    y: snapToGrid(clamp(80 + row * 100, 20, BOARD_HEIGHT - def.height)),
    value: type === 'CLOCK' ? 1 : 0,
    outputVal: type === 'CLOCK' ? 1 : 0,
    inputVals: Array(def.inputs).fill(0),
  };
  state.circuit.gates.push(gate);
  renderAllGates();
  renderAllWires();
  updateSignalVisuals();
  updateStats();
  persistCircuit();
  setStatus(`Placed ${def.label} (#${gate.id}). Drag to move or click pins to wire.`);
}

function loadCircuitObject(nextCircuit, notice) {
  cancelPendingWire();
  state.circuit = nextCircuit;
  state.timingHistory.clear();
  recordTimingSample();
  renderAllGates();
  renderAllWires();
  updateSignalVisuals();
  drawTimingDiagram();
  updateStats();
  persistCircuit();
  setStatus(notice);
}

function exportJson() {
  const payload = JSON.stringify(state.circuit, null, 2);
  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'gatecraft-circuit.json';
  link.click();
  URL.revokeObjectURL(url);
  setStatus('Exported circuit to gatecraft-circuit.json.');
}

function handleImportFile(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;

  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      const normalized = normalizeImportedCircuit(parsed);
      loadCircuitObject(
        normalized,
        `Imported ${normalized.gates.length} gates & ${normalized.wires.length} wires (Next ID: ${normalized.nextGateId}).`,
      );
    } catch (err) {
      setStatus(`Import failed: ${err?.message || 'Invalid JSON file.'}`, true);
    }
  };
  reader.readAsText(file);
}

function bindEvents() {
  els.playPauseBtn.addEventListener('click', () => {
    state.isPlaying = !state.isPlaying;
    els.playPauseBtn.textContent = state.isPlaying ? 'Pause' : 'Play';
    els.playPauseBtn.setAttribute('aria-pressed', String(state.isPlaying));
    restartTimer();
  });

  els.stepBtn.addEventListener('click', () => {
    if (state.isPlaying) {
      state.isPlaying = false;
      els.playPauseBtn.textContent = 'Play';
      els.playPauseBtn.setAttribute('aria-pressed', 'false');
      restartTimer();
    }
    runTick();
  });

  els.tickSpeedSlider.addEventListener('input', () => {
    state.ticksPerSec = Number(els.tickSpeedSlider.value) || 4;
    els.tickSpeedLabel.textContent = `${state.ticksPerSec} Hz`;
    if (state.isPlaying) restartTimer();
  });

  els.addButtons.forEach((btn) => {
    btn.addEventListener('click', () => addComponent(btn.dataset.type));
  });

  els.presetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.preset;
      const preset = createPresetCircuit(name);
      loadCircuitObject(preset, `Loaded preset: ${btn.textContent.trim()}.`);
    });
  });

  els.exportJsonBtn.addEventListener('click', exportJson);
  els.importJsonBtn.addEventListener('click', () => els.importFileInput.click());
  els.importFileInput.addEventListener('change', handleImportFile);

  els.clearBoardBtn.addEventListener('click', () => {
    loadCircuitObject(
      { tickCount: 0, nextGateId: 1, nextWireId: 1, gates: [], wires: [] },
      'Board cleared.',
    );
  });

  els.circuitBoard.addEventListener('pointermove', (event) => {
    if (state.pendingWire) {
      const gate = state.circuit.gates.find((g) => g.id === state.pendingWire.gateId);
      if (gate) {
        const p1 = getPinPosition(gate, 'out', state.pendingWire.pinIndex);
        const pt = boardCoordsFromEvent(event);
        els.draftWire.setAttribute('d', bezierPath(p1.x, p1.y, pt.x, pt.y));
      }
    }

    if (state.drag) {
      const { gate, node, offsetX, offsetY } = state.drag;
      const def = GATE_DEFS[gate.type];
      const pt = boardCoordsFromEvent(event);
      gate.x = snapToGrid(clamp(pt.x - offsetX, 0, BOARD_WIDTH - def.width));
      gate.y = snapToGrid(clamp(pt.y - offsetY, 0, BOARD_HEIGHT - def.height));
      node.style.left = `${gate.x}px`;
      node.style.top = `${gate.y}px`;
      refreshWirePositions();
    }
  });

  window.addEventListener('pointerup', () => {
    if (state.drag) {
      state.drag = null;
      persistCircuit();
    }
  });

  els.circuitBoard.addEventListener('click', () => {
    if (state.pendingWire) {
      cancelPendingWire();
      setStatus('Wiring cancelled.');
    }
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.pendingWire) {
      cancelPendingWire();
      setStatus('Wiring cancelled.');
    }
  });

  const cleanup = () => {
    if (state.simTimer !== null) {
      window.clearInterval(state.simTimer);
      state.simTimer = null;
    }
  };
  window.addEventListener('resize', drawTimingDiagram);
  window.addEventListener('beforeunload', cleanup);
  window.addEventListener('pagehide', cleanup);
}

function init() {
  renderAllGates();
  renderAllWires();
  recordTimingSample();
  updateSignalVisuals();
  drawTimingDiagram();
  updateStats();
  bindEvents();
  restartTimer();
}

init();
