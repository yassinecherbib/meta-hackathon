// A second system for the tests: an RC circuit discharging. It shares no code path with the pendulum
// (ohms, farads, volts, a value_at measure and a charge invariant), so it proves the engine is general.
export const RC_TEXT = "A capacitor discharging through a resistor keeps less than 1% of its initial voltage after 5 RC, whatever the resistance between 1 kΩ and 100 kΩ.";
export const RC_EX = {
  schema: "prelab.extraction/0.1", hypothesis_id: "", field: "electronics", system: "RC circuit",
  claim: { statement: "V(5RC)/V0 < 1% for R in 1–100 kΩ", quantity: "Vf", tolerance: "eps", domain: { variable: "R", min: 1, max: 100, unit: "kΩ" }, quote: "less than 1% of its initial voltage after 5 RC" },
  variables: [
    { symbol: "t", name: "Time", role: "independent", unit: "s", definition: "Time.", source: { kind: "model", reason: "clock" } },
    { symbol: "V", name: "Capacitor voltage", role: "state", unit: "V", definition: "Voltage across the capacitor.", source: { kind: "model", reason: "state" }, objects: ["cap"] },
    { symbol: "V0", name: "Initial voltage", role: "parameter", unit: "V", value: 5, range: [0.001, 1000], definition: "Voltage at t = 0.", source: { kind: "default", reason: "not stated" } },
    { symbol: "R", name: "Resistance", role: "swept", unit: "kΩ", value: 10, range: [0.001, 1e6], definition: "Discharge resistor.", source: { kind: "hypothesis", quote: "between 1 kΩ and 100 kΩ" }, objects: ["res"] },
    { symbol: "C", name: "Capacitance", role: "parameter", unit: "µF", value: 10, range: [1e-6, 1e6], definition: "Capacitor.", source: { kind: "default", reason: "not stated" } },
    { symbol: "Vf", name: "Voltage after 5 RC", role: "measured", unit: "V", definition: "V at t = 5RC.", source: { kind: "hypothesis", quote: "after 5 RC" } },
    { symbol: "eps", name: "Tolerance", role: "parameter", unit: "%", value: 1, range: [0, 100], definition: "Allowed fraction.", source: { kind: "hypothesis", quote: "less than 1%" } },
    { symbol: "Q", name: "Charge plus discharged charge", role: "derived", unit: "C", definition: "C·V + q.", source: { kind: "model", reason: "invariant" } },
    { symbol: "q", name: "Charge that left through R", role: "state", unit: "C", definition: "∫ V/R dt.", source: { kind: "model", reason: "invariant" } }
  ],
  assumptions: [{ id: "A1", kind: "implicit", text: "Ideal components.", why: "No leakage.", effect: "dV/dt = −V/(RC)", vars: ["R", "C"], status: "accepted" }]
};
export const RC_MODEL = {
  schema: "prelab.model/0.2", system: "RC discharge",
  equations: [
    { id: "E1", kind: "ode", state: "V", rhs: "-V/(R*C)", label: "Kirchhoff" },
    { id: "E2", kind: "ode", state: "q", rhs: "V/R", label: "charge through R" },
    { id: "E3", kind: "ic", state: "V", rhs: "V0" }, { id: "E4", kind: "ic", state: "q", rhs: "0" },
    { id: "E5", kind: "def", lhs: "Q", rhs: "C*V + q", label: "charge conservation" },
    { id: "E6", kind: "claim", lhs: "Vf/V0", op: "<", rhs: "eps" }
  ],
  measure: { Vf: { method: "value_at", of: "V", t: "5*R*C" } },
  prediction: { Vf: "V0*exp(-5)" },
  invariants: [{ expr: "Q", tol: 1e-6 }],
  solver: { method: "RK4", dt: 1e-3, duration: "6*R*C", sample_every: 10 },
  sweep: { variable: "R", from: 1, to: 100, step: 33 }
};
// a schematic, not a geometry: symbol-free constants are scene metres
export const RC_SCENE = { schema: "prelab.scene/0.1", frame: { width: "0.1", center: ["0", "0"] }, objects: [
  { id: "cap", shape: "gauge", value: "V", min: "0", max: "V0" }, { id: "res", shape: "rect", at: ["0", "0"], size: ["0.02", "0.01"] }] };
