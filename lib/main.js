const { CompositeDisposable, Disposable } = require("lumine");
let subscriptions = null;
let lifetime = null;
let kernelEdge = null;
let executionEdge = null;
let kernelEdges = [];
let executionEdges = [];
let panel = null;
let panels = new Map();
let history = null;

function refuse(status, reason) {
  return {
    accepted: false,
    done: Promise.resolve({
      status,
      reason,
      error: { ename: "PromptUnavailable", evalue: reason },
    }),
  };
}
function activate() {
  lifetime = new Set();
  panels = new Map();
  history = null;
  panel = null;
  kernelEdge = executionEdge = null;
  kernelEdges = [];
  executionEdges = [];
  subscriptions = new CompositeDisposable(
    lumine.commands.add("lumine-workspace", {
      "jupyter-prompt:toggle-focus": (event) => toggleFocus(event),
    }),
  );
}
function deactivate() {
  const pending = lifetime;
  lifetime = null;
  for (const controller of pending ?? []) controller.abort();
  pending?.clear();
  subscriptions?.dispose();
  subscriptions = null;
  for (const view of panels.values()) view.destroy();
  panels.clear();
  history?.destroy();
  history = null;
  panel = null;
  kernelEdge = executionEdge = null;
  kernelEdges = [];
  executionEdges = [];
}
function consumeJupyterKernel(service) {
  const owner = lifetime;
  const edges = kernelEdges;
  const edge = (kernelEdge = { service });
  edges.push(edge);
  return new Disposable(() => {
    const index = edges.indexOf(edge);
    if (index !== -1) edges.splice(index, 1);
    if (lifetime !== owner || kernelEdges !== edges || kernelEdge !== edge) return;
    kernelEdge = edges.at(-1) ?? null;
  });
}
function consumeJupyterExecution(service) {
  const owner = lifetime;
  const edges = executionEdges;
  const edge = (executionEdge = { service });
  edges.push(edge);
  return new Disposable(() => {
    const index = edges.indexOf(edge);
    if (index !== -1) edges.splice(index, 1);
    if (lifetime !== owner || executionEdges !== edges || executionEdge !== edge) return;
    executionEdge = edges.at(-1) ?? null;
  });
}
function getActiveSession() {
  try {
    return kernelEdge?.service.getActiveKernel() || null;
  } catch {
    return null;
  }
}
async function executePrompt(code, session) {
  const owner = lifetime;
  if (!owner || !kernelEdge || session.isDestroyed())
    return refuse("unavailable", "The selected Jupyter session is no longer available.");
  const edge = executionEdge;
  if (!edge)
    return refuse(
      "unavailable",
      "The selected Jupyter session or execution service is unavailable.",
    );

  const generation = session.generation;
  const controller = new AbortController();
  owner.add(controller);
  const release = () => owner.delete(controller);
  try {
    const receipt = await edge.service.execute({
      session,
      generation,
      code,
      signal: controller.signal,
    });
    // Accepted work belongs to its core Session. Provider retirement must not
    // replace an unknown outcome with caller cancellation or reroute the code.
    return { ...receipt, done: receipt.done.finally(release) };
  } catch (error) {
    release();
    return refuse("error", error.message || String(error));
  }
}
function toggleFocus(event) {
  if (!lifetime) return;
  const window = event
    ? lumine.workspace.resolveCommandContext(event).window
    : (lumine.workspace.getFocusedWindow() ?? lumine.workspace.getMainWindow());
  let view = panels.get(window);
  if (!view) {
    const PromptPanel = require("./prompt-panel");
    const PromptHistory = require("./prompt-history");
    history ??= new PromptHistory();
    view = new PromptPanel(getActiveSession, executePrompt, { window, history });
    const ownedPanels = panels;
    const owner = subscriptions;
    const subscription = window.onWillDestroy(() => {
      ownedPanels.delete(window);
      if (panel === view) panel = null;
      owner.remove(subscription);
      subscription.dispose();
      view.destroy();
    });
    owner.add(subscription);
    panels.set(window, view);
  }
  panel = view;
  return view.toggleFocus();
}
module.exports = {
  provideBackgroundTips() {
    return {
      packageName: "jupyter-prompt",
      tips: [
        "You can run code on the current Jupyter kernel with {{ 'jupyter-prompt:toggle-focus' | keystroke }}",
      ],
    };
  },
  activate,
  deactivate,
  consumeJupyterKernel,
  consumeJupyterExecution,
  getPromptPanel: () => panel,
  getKernelProvider: () => kernelEdge?.service || null,
  getExecutionService: () => executionEdge?.service || null,
};
