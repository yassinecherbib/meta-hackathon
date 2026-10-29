// The pendulum worked example in the general format. The extraction and reasoning are CORE's recorded
// JSON (the same the page shows); the model gains the general fields (prediction, invariants, sweep,
// not_assumed), and the scene and the reference bindings are new. Used by the recorded provider and
// as the regression fixture.
import { CORE } from "../core.mjs";

const clone = o => JSON.parse(JSON.stringify(o));

export const HYPOTHESIS = CORE.EXAMPLE_HYPOTHESIS;
export const EXTRACTION = clone(CORE.EXTRACTION);
export const REASONING = clone(CORE.REASONING);

export const MODEL = Object.assign(clone(CORE.MODEL), {
  schema: "prelab.model/0.2",
  prediction: { T: "T0" },                       // the formula under test (E5), per measured quantity
  invariants: [{ expr: "E + W", tol: 1e-6, label: "mechanical energy plus the work done by drag" }],
  sweep: { variable: "theta0", from: 5, to: 60, step: 2.5 },
  not_assumed: ["A3"]                            // the approximation the claim tests is not in the dynamics
});

const BOB = ["L*sin(theta)", "-L*cos(theta)"];
export const SCENE = {
  schema: "prelab.scene/0.1",
  frame: { width: "2.6*L", center: ["0", "-0.55*L"] },
  objects: [
    { id: "pivot", shape: "point", at: ["0", "0"] },
    { id: "rod", shape: "line", from: ["0", "0"], to: BOB },
    { id: "arc", shape: "angle", center: ["0", "0"], from: "-pi/2", to: "theta - pi/2", label: "theta" },
    { id: "ghost", shape: "circle", at: ["L*sin(theta0)", "-L*cos(theta0)"], r: "0.05*L", style: "dashed" },
    { id: "linbob", shape: "circle", at: ["L*sin(theta0*cos(2*pi*t/T0))", "-L*cos(theta0*cos(2*pi*t/T0))"], r: "0.05*L", style: "dashed" },
    { id: "bob", shape: "circle", at: BOB, r: "0.05*L" },
    { id: "vel", shape: "arrow", at: BOB, vec: ["L*omega*cos(theta)", "L*omega*sin(theta)"], scale: { value: 0.1, unit: "s" } },
    { id: "gvec", shape: "arrow", at: BOB, vec: ["0", "-m*g"], scale: { value: 0.05, unit: "m/N" } },
    { id: "drag", shape: "arrow", at: BOB, vec: ["-b*L*omega*cos(theta)", "-b*L*omega*sin(theta)"], scale: { value: 0.5, unit: "m/N" } },
    { id: "clock", shape: "label", at: ["0.7*L", "-1.15*L"], text: "T = {T}" }
  ]
};

export const BINDINGS = [
  { reference: "R1-pendulum-exact", x: { name: "theta0", symbol: "theta0" }, y: { name: "T", symbol: "T" },
    inputs: [{ name: "L", symbol: "L" }, { name: "g", symbol: "g" }], conditions: [{ name: "b", symbol: "b" }],
    why: "The exact period of the same system (point mass, rigid rod, uniform gravity) as a function of the release amplitude: it checks the solver over the whole swept domain with drag switched off.",
    caveats: ["Valid only without drag; the comparison sets b = 0."] },
  { reference: "D1-pendulum-bench", x: { name: "theta0_deg", symbol: "theta0" }, y: { name: "T_s", symbol: "T" },
    conditions: [{ name: "L", symbol: "L" }, { name: "g", symbol: "g" }],
    unmodelled: [{ name: "rod_mass_ratio", reason: "The model treats the rod as massless (A1); the bench rod is 3% of the bob's mass, which shifts T by well under σ." }],
    why: "Measured periods of a 1.000 m pendulum against the release amplitude: the same quantity and the same swept variable as the claim.",
    caveats: ["Illustrative data: shown, but it cannot validate the model on its own."] }
];

export const CHAT = CORE.CHAT;
