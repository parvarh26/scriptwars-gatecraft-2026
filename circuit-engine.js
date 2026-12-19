export const GRID_SIZE = 20;
export const BOARD_WIDTH = 980;
export const BOARD_HEIGHT = 540;

export const GATE_DEFS = {
  INPUT: { label: 'Toggle In', inputs: 0, outputs: 1, width: 112, height: 62 },
  CLOCK: { label: 'Clock', inputs: 0, outputs: 1, width: 112, height: 62 },
  LED: { label: 'LED Out', inputs: 1, outputs: 0, width: 112, height: 62 },
  NOT: { label: 'NOT', inputs: 1, outputs: 1, width: 110, height: 62 },
  AND: { label: 'AND', inputs: 2, outputs: 1, width: 116, height: 74 },
  OR: { label: 'OR', inputs: 2, outputs: 1, width: 116, height: 74 },
  XOR: { label: 'XOR', inputs: 2, outputs: 1, width: 116, height: 74 },
  NOR: { label: 'NOR', inputs: 2, outputs: 1, width: 116, height: 74 },
};

export function snapToGrid(val) {
  return Math.round(val / GRID_SIZE) * GRID_SIZE;
}

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function evaluateGate(gate, inputs, tickCount) {
  const a = inputs[0] ? 1 : 0;
  const b = inputs[1] ? 1 : 0;
  switch (gate.type) {
    case 'INPUT':
      return gate.value ? 1 : 0;
    case 'CLOCK':
      // Toggles every 2 ticks so square waves remain easy to inspect
      return Math.floor(tickCount / 2) % 2 === 0 ? 1 : 0;
    case 'LED':
      return a;
    case 'NOT':
      return a ? 0 : 1;
    case 'AND':
      return a & b;
    case 'OR':
      return a | b;
    case 'XOR':
      return a ^ b;
    case 'NOR':
      return (a | b) ? 0 : 1;
    default:
      return 0;
  }
}

/**
 * Computes exact SVG pin centers for a gate node on the fixed-size board.
 */
export function getPinPosition(gate, kind, pinIndex) {
  const def = GATE_DEFS[gate.type];
  const w = def ? def.width : 116;
  const h = def ? def.height : 74;

  if (kind === 'in') {
    const count = def ? def.inputs : 1;
    const step = h / (count + 1);
    return { x: gate.x, y: gate.y + step * (pinIndex + 1) };
  }
  return { x: gate.x + w, y: gate.y + h / 2 };
}

/**
 * Double-buffered discrete tick evaluation loop.
 * Phase 1 reads ONLY from previous tick's wire/gate output buffers into nextOutputs Map.
 * Phase 2 commits nextOutputs into gates and propagates wire signals.
 * Safe for cycles such as 2-gate NOR SR-Latches or ring oscillators (zero recursion).
 */
export function stepSimulation(circuit) {
  const gateMap = new Map();
  for (const gate of circuit.gates) {
    gateMap.set(gate.id, gate);
  }

  // Build lookup for which wire drives each (gateId, inputPinIndex)
  const drivenByWire = new Map();
  for (const wire of circuit.wires) {
    drivenByWire.set(`${wire.toGateId}:${wire.toPin}`, wire);
  }

  // Phase 1: Read previous wire signals and compute next buffered gate states
  const nextOutputs = new Map();
  const nextInputs = new Map();
  const nextTick = circuit.tickCount + 1;

  for (const gate of circuit.gates) {
    const def = GATE_DEFS[gate.type];
    const inCount = def ? def.inputs : 0;
    const inputs = [];
    for (let i = 0; i < inCount; i++) {
      const wire = drivenByWire.get(`${gate.id}:${i}`);
      inputs.push(wire ? (wire.signal ? 1 : 0) : 0);
    }
    nextInputs.set(gate.id, inputs);
    nextOutputs.set(gate.id, evaluateGate(gate, inputs, nextTick));
  }

  // Phase 2: Commit buffered gate outputs and update wire signals atomically
  circuit.tickCount = nextTick;
  for (const gate of circuit.gates) {
    gate.inputVals = nextInputs.get(gate.id) ?? [];
    gate.outputVal = nextOutputs.get(gate.id) ?? 0;
    if (gate.type === 'LED') {
      gate.value = gate.inputVals[0] ?? 0;
    } else if (gate.type === 'CLOCK') {
      gate.value = gate.outputVal;
    }
  }

  for (const wire of circuit.wires) {
    const srcGate = gateMap.get(wire.fromGateId);
    wire.signal = srcGate ? (srcGate.outputVal ? 1 : 0) : 0;
  }
}

/**
 * Adds a wire from an output pin to an input pin, replacing any existing driver on that input pin.
 */
export function addWireToCircuit(circuit, { fromGateId, fromPin = 0, toGateId, toPin = 0 }) {
  const srcExists = circuit.gates.some((g) => g.id === fromGateId);
  const dstExists = circuit.gates.some((g) => g.id === toGateId);
  if (!srcExists || !dstExists) return null;

  // Enforce single driver per input pin cleanly
  circuit.wires = circuit.wires.filter(
    (w) => !(w.toGateId === toGateId && w.toPin === toPin),
  );

  const srcGate = circuit.gates.find((g) => g.id === fromGateId);
  const wire = {
    id: circuit.nextWireId++,
    fromGateId,
    fromPin,
    toGateId,
    toPin,
    signal: srcGate ? (srcGate.outputVal ? 1 : 0) : 0,
  };
  circuit.wires.push(wire);
  return wire;
}

/**
 * Removes a gate and cleans up every attached wire so zero dangling edges remain.
 */
export function deleteGateFromCircuit(circuit, gateId) {
  const beforeWires = circuit.wires.length;
  circuit.wires = circuit.wires.filter(
    (w) => w.fromGateId !== gateId && w.toGateId !== gateId,
  );
  const removedWires = beforeWires - circuit.wires.length;
  circuit.gates = circuit.gates.filter((g) => g.id !== gateId);
  return { removedWires };
}

/**
 * Computes monotonic IDs above all imported gates/wires so future placements never clash.
 */
export function normalizeImportedCircuit(raw) {
  if (!raw || !Array.isArray(raw.gates) || !Array.isArray(raw.wires)) {
    throw new Error('JSON must contain "gates" and "wires" arrays.');
  }

  const gates = [];
  const gateIdSet = new Set();
  let maxGateId = 0;

  for (const g of raw.gates) {
    const id = Number(g.id);
    if (!Number.isFinite(id) || id <= 0 || !GATE_DEFS[g.type]) {
      throw new Error(`Invalid gate entry in JSON: ${JSON.stringify(g)}`);
    }
    maxGateId = Math.max(maxGateId, id);
    gateIdSet.add(id);
    const def = GATE_DEFS[g.type];
    gates.push({
      id,
      type: g.type,
      label: typeof g.label === 'string' && g.label.trim() ? g.label.trim() : def.label,
      x: snapToGrid(clamp(Number(g.x) || 60, 0, BOARD_WIDTH - def.width)),
      y: snapToGrid(clamp(Number(g.y) || 60, 0, BOARD_HEIGHT - def.height)),
      value: g.value ? 1 : 0,
      outputVal: g.outputVal ? 1 : 0,
      inputVals: Array(def.inputs).fill(0),
    });
  }

  const wires = [];
  let maxWireId = 0;
  for (const w of raw.wires) {
    const id = Number(w.id);
    const fromGateId = Number(w.fromGateId);
    const toGateId = Number(w.toGateId);
    if (!gateIdSet.has(fromGateId) || !gateIdSet.has(toGateId)) continue;
    const resolvedId = Number.isFinite(id) && id > 0 ? id : maxWireId + 1;
    maxWireId = Math.max(maxWireId, resolvedId);
    wires.push({
      id: resolvedId,
      fromGateId,
      fromPin: Number(w.fromPin) || 0,
      toGateId,
      toPin: Number(w.toPin) || 0,
      signal: w.signal ? 1 : 0,
    });
  }

  return {
    tickCount: Number(raw.tickCount) || 0,
    nextGateId: maxGateId + 1,
    nextWireId: maxWireId + 1,
    gates,
    wires,
  };
}

export function createPresetCircuit(presetName) {
  if (presetName === 'sr-latch') {
    return normalizeImportedCircuit({
      tickCount: 0,
      gates: [
        { id: 1, type: 'INPUT', label: 'SET', x: 80, y: 120, value: 1, outputVal: 1 },
        { id: 2, type: 'INPUT', label: 'RESET', x: 80, y: 340, value: 0, outputVal: 0 },
        { id: 3, type: 'NOR', label: 'NOR Top', x: 340, y: 140, value: 0, outputVal: 0 },
        { id: 4, type: 'NOR', label: 'NOR Bot', x: 340, y: 320, value: 0, outputVal: 1 },
        { id: 5, type: 'LED', label: 'Qbar', x: 640, y: 140, value: 0, outputVal: 0 },
        { id: 6, type: 'LED', label: 'Q', x: 640, y: 320, value: 1, outputVal: 1 },
      ],
      wires: [
        { id: 1, fromGateId: 1, fromPin: 0, toGateId: 3, toPin: 0, signal: 1 },
        { id: 2, fromGateId: 2, fromPin: 0, toGateId: 4, toPin: 1, signal: 0 },
        // Cross-coupled feedback loop (NOR Top -> NOR Bot, NOR Bot -> NOR Top)
        { id: 3, fromGateId: 3, fromPin: 0, toGateId: 4, toPin: 0, signal: 0 },
        { id: 4, fromGateId: 4, fromPin: 0, toGateId: 3, toPin: 1, signal: 1 },
        { id: 5, fromGateId: 3, fromPin: 0, toGateId: 5, toPin: 0, signal: 0 },
        { id: 6, fromGateId: 4, fromPin: 0, toGateId: 6, toPin: 0, signal: 1 },
      ],
    });
  }

  if (presetName === 'half-adder') {
    return normalizeImportedCircuit({
      tickCount: 0,
      gates: [
        { id: 1, type: 'INPUT', label: 'In A', x: 80, y: 120, value: 1, outputVal: 1 },
        { id: 2, type: 'INPUT', label: 'In B', x: 80, y: 320, value: 1, outputVal: 1 },
        { id: 3, type: 'XOR', label: 'XOR', x: 360, y: 120, value: 0, outputVal: 0 },
        { id: 4, type: 'AND', label: 'AND', x: 360, y: 320, value: 0, outputVal: 0 },
        { id: 5, type: 'LED', label: 'SUM', x: 640, y: 120, value: 0, outputVal: 0 },
        { id: 6, type: 'LED', label: 'CARRY', x: 640, y: 320, value: 0, outputVal: 0 },
      ],
      wires: [
        { id: 1, fromGateId: 1, fromPin: 0, toGateId: 3, toPin: 0, signal: 1 },
        { id: 2, fromGateId: 2, fromPin: 0, toGateId: 3, toPin: 1, signal: 1 },
        { id: 3, fromGateId: 1, fromPin: 0, toGateId: 4, toPin: 0, signal: 1 },
        { id: 4, fromGateId: 2, fromPin: 0, toGateId: 4, toPin: 1, signal: 1 },
        { id: 5, fromGateId: 3, fromPin: 0, toGateId: 5, toPin: 0, signal: 0 },
        { id: 6, fromGateId: 4, fromPin: 0, toGateId: 6, toPin: 0, signal: 0 },
      ],
    });
  }

  // Default: Clocked Oscillator + Enable gate
  return normalizeImportedCircuit({
    tickCount: 0,
    gates: [
      { id: 1, type: 'CLOCK', label: 'CLK', x: 80, y: 120, value: 1, outputVal: 1 },
      { id: 2, type: 'INPUT', label: 'ENABLE', x: 80, y: 300, value: 1, outputVal: 1 },
      { id: 3, type: 'AND', label: 'GATE', x: 340, y: 180, value: 0, outputVal: 0 },
      { id: 4, type: 'NOT', label: 'INV', x: 540, y: 280, value: 0, outputVal: 0 },
      { id: 5, type: 'LED', label: 'OUT', x: 740, y: 160, value: 0, outputVal: 0 },
      { id: 6, type: 'LED', label: 'INV_OUT', x: 740, y: 280, value: 0, outputVal: 0 },
    ],
    wires: [
      { id: 1, fromGateId: 1, fromPin: 0, toGateId: 3, toPin: 0, signal: 1 },
      { id: 2, fromGateId: 2, fromPin: 0, toGateId: 3, toPin: 1, signal: 1 },
      { id: 3, fromGateId: 3, fromPin: 0, toGateId: 5, toPin: 0, signal: 0 },
      { id: 4, fromGateId: 3, fromPin: 0, toGateId: 4, toPin: 0, signal: 0 },
      { id: 5, fromGateId: 4, fromPin: 0, toGateId: 6, toPin: 0, signal: 0 },
    ],
  });
}
