# GateCraft (Lite) - Fixed-Grid Digital Logic Simulator

A Pure Vanilla HTML5, CSS3, `<svg>` / Canvas, and ES6+ JavaScript digital logic simulator built for **Script Wars 2026 (Task #05)** featuring snap-to-grid component placement and dragging, interactive Bezier wiring, a feedback-safe double-buffered tick engine, live timing waveforms, presets, JSON export/import, and `localStorage` persistence.

## Preview

### Desktop (`1280x800` - SR-Latch Feedback Circuit & Timing Diagram)
![GateCraft Desktop](./screenshots/desktop.png)

### Mobile (`390x844` - Clocked Oscillator & Square-Wave Trace)
![GateCraft Mobile](./screenshots/mobile.png)

## Features Implemented

- **Checkpoint 1 - Fixed-Grid Workspace & Wiring:**
  - Snap-to-grid (`20px`) `980x540` fixed board supporting **Toggle Input (`INPUT`)**, **Clock Pulse (`CLOCK`)**, **LED Output (`LED`)**, **`AND`**, **`OR`**, **`NOT`**, **`XOR`**, and **`NOR`**.
  - Click Output pin -> Click Input pin Bezier SVG wiring with dashed live preview wire (`#draftWire`), `Esc`/board-click cancel, click-wire deletion, and real-time HIGH (`1` green glow) vs LOW (`0` slate) signals on pins, wires, toggles, and LEDs.
- **Checkpoint 2 - Feedback-Safe Double-Buffered Tick Engine:**
  - Discrete synchronous tick loop (`stepSimulation(circuit)` in `circuit-engine.js`) with **Play / Pause**, **Step**, adjustable **Tick Speed (`1 - 15 Hz`)**, and live tick counter. Simulates cross-coupled `NOR` SR-Latches and ring oscillators smoothly with zero recursion (`O(V + E)` per tick).
- **Checkpoint 3 - Save, Load & Presets:**
  - One-click presets (**Load SR-Latch**, **Load Half Adder**, **Load Clocked Oscillator**), **Export JSON** (`gatecraft-circuit.json`), validated **Import JSON**, and automatic `localStorage` persistence (`gatecraft.circuit.v1`).
- **Optional Story - Clock Pulse & Live Signal Timing Diagram:**
  - Renders real-time HIGH/LOW square-wave traces across `INPUT`, `CLOCK`, and `LED` nodes onto `<canvas id="timingCanvas">`.

## Circuit JSON Schema

```json
{
  "tickCount": 4,
  "nextGateId": 7,
  "nextWireId": 7,
  "gates": [
    { "id": 1, "type": "INPUT", "label": "SET", "x": 80, "y": 120, "value": 1, "outputVal": 1, "inputVals": [] }
  ],
  "wires": [
    { "id": 1, "fromGateId": 1, "fromPin": 0, "toGateId": 3, "toPin": 0, "signal": 1 }
  ]
}
```

---

## README Questions

### Question 01
> Open your `stepSimulation` function and walk me through two ticks of an SR-Latch using your actual variables. What would break in your code if you updated the wire values directly instead of using a second buffer?

In `stepSimulation(circuit)` (`circuit-engine.js`), evaluation happens in two strictly separated phases using `nextOutputs` and `nextInputs` Maps as the second buffer:

Let our **SR-Latch** start with `SET (#1) = 1`, `RESET (#2) = 0`, `NOR Top (#3, Qbar) = 0`, `NOR Bot (#4, Q) = 1`, and cross-coupled feedback wires `wire#3 (#3 -> #4)` and `wire#4 (#4 -> #3)`. At `tick 0`, the wires hold `wire#1 = 1` (`SET`), `wire#2 = 0` (`RESET`), `wire#3 = 0`, `wire#4 = 1`:

1. **Tick 1 (`nextTick = 1`):**
   - **Phase 1 (Read from previous `wire.signal` into `nextOutputs`):**
     - `gate #3` (`NOR Top`): reads `wire#1 (1)` and `wire#4 (1)` -> `evaluateGate('NOR', [1, 1]) = 0` -> `nextOutputs.set(3, 0)`.
     - `gate #4` (`NOR Bot`): reads `wire#3 (0)` and `wire#2 (0)` -> `evaluateGate('NOR', [0, 0]) = 1` -> `nextOutputs.set(4, 1)`.
   - **Phase 2 (Commit to gates & wires):**
     - `gate #3.outputVal = 0`, `gate #4.outputVal = 1`.
     - `wire#3.signal = 0`, `wire#4.signal = 1`, `wire#5.signal = 0` (`Qbar = 0`), `wire#6.signal = 1` (`Q = 1`).
2. **Tick 2 (`nextTick = 2`, now suppose user switches `SET #1` to `0` while keeping `RESET #2 = 0`):**
   - **Phase 1:**
     - `gate #3` reads `wire#1 (0)` and `wire#4 (1)` -> `NOR(0, 1) = 0` -> `nextOutputs.set(3, 0)`.
     - `gate #4` reads `wire#3 (0)` and `wire#2 (0)` -> `NOR(0, 0) = 1` -> `nextOutputs.set(4, 1)`.
   - **Phase 2:**
     - `Q (#6)` remains latched at `1` and `Qbar (#5)` stays `0` (stable memory state).

**What breaks without the second buffer (`nextOutputs`):**
If Phase 1 updated `wire.signal` immediately inside the first `for (const gate of circuit.gates)` loop, whichever gate appeared later in `circuit.gates` (`NOR Bot #4` vs `NOR Top #3`) would read the **same-tick** freshly mutated `wire#3.signal` while earlier gates read the **previous-tick** state. In symmetric transitions (or `S=1, R=1 -> S=0, R=0` race conditions or a 2-gate oscillator), gate ordering in the `gates` array would cause glitches, skipped half-cycles, or asymmetric oscillation within a single tick instead of deterministic synchronous propagation.

---

### Question 02
> When I delete a gate that has 3 wires attached, show me everything you clean up in your state and on the screen. Also, after I import a saved JSON file and place a new gate, how do you stop its ID from clashing with the imported ones?

1. **Full Cleanup When Deleting a Gate With 3+ Wires (`deleteGate(gateId)` in `app.js` + `deleteGateFromCircuit` in `circuit-engine.js`):**
   - **Graph State:** `deleteGateFromCircuit(circuit, gateId)` filters `circuit.wires = circuit.wires.filter((w) => w.fromGateId !== gateId && w.toGateId !== gateId)` (removing all 3 attached input/output wires with zero dangling edges) and removes the gate from `circuit.gates`.
   - **Controller & Timing State:** `deleteGate(gateId)` calls `cancelPendingWire()` if `state.pendingWire?.gateId === gateId` (clearing the pending connection and hiding `#draftWire`) and deletes `gateId` from `state.timingHistory`.
   - **Screen (DOM & SVG) & Persistence:** Calls `renderAllGates()` (clearing `#gatesLayer` and unmounting the deleted `.gate-node`), `renderAllWires()` (clearing `#wiresGroup` and rebuilding only surviving SVG `<path>` elements so all 3 attached SVG wires vanish immediately), `updateSignalVisuals()`, `drawTimingDiagram()`, `updateStats()`, and `persistCircuit()` (syncing updated state to `localStorage`).

2. **Preventing ID Clashes After JSON Import (`normalizeImportedCircuit` in `circuit-engine.js`):**
   During JSON import, `normalizeImportedCircuit(raw)` scans every imported gate and wire ID to compute:
   ```js
   maxGateId = Math.max(maxGateId, id);
   maxWireId = Math.max(maxWireId, id);
   return {
     ...,
     nextGateId: maxGateId + 1,
     nextWireId: maxWireId + 1,
     gates,
     wires,
   };
   ```
   When the user subsequently clicks any component button in `addComponent(type)` (`app.js`), it assigns `id: state.circuit.nextGateId++` (and `addWireToCircuit` assigns `id: circuit.nextWireId++`). Since counters start strictly above the highest imported ID, newly placed gates and wires can never collide with imported IDs.

---

## Run Locally

Serve the repository root over any static HTTP server:

```bash
python3 -m http.server 8080
```

Open `http://127.0.0.1:8080/` in your browser.
