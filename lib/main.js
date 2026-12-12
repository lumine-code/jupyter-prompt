const { CompositeDisposable, Disposable, ServiceSelection } = require("lumine");
let subscriptions = null;
let lifetime = null;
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
  lifetime = {
    kernel: new ServiceSelection(),
    execution: new ServiceSelection(),
    pending: new Set(),
  };
  panels = new Map();
  history = null;
  panel = null;
  subscriptions = new CompositeDisposable(
    lumine.commands.add("lumine-workspace", {
      "jupyter-prompt:toggle-focus": (event) => toggleFocus(event),
    }),
  );
}
function deactivate() {
  const owner = lifetime;
  lifetime = null;
  owner?.kernel.dispose();
  owner?.execution.dispose();
  for (const controller of owner?.pending ?? []) controller.abort();
  owner?.pending.clear();
  subscriptions?.dispose();
  subscriptions = null;
  for (const view of panels.values()) view.destroy();
  panels.clear();
  history?.destroy();
  history = null;
  panel = null;
}
function consumeJupyterKernel(service, delivery) {
  return lifetime?.kernel.add(service, delivery) ?? new Disposable();
}
function consumeJupyterExecution(service, delivery) {
  return lifetime?.execution.add(service, delivery) ?? new Disposable();
}
function getKernelProvider() {
  return lifetime?.kernel.current ?? null;
}
function getExecutionService() {
  return lifetime?.execution.current ?? null;
}
function getActiveSession(window) {
  try {
    const provider = getKernelProvider();
    if (!provider || window.isDestroyed()) return null;
    const item = window.getEditorContainer().getActivePaneItem();
    if (item) return provider.getKernelForItem(item);
    // The main window can own a standalone session without an open document.
    // An empty auxiliary window must never borrow another window's session.
    return window === lumine.workspace.getMainWindow() ? provider.getActiveKernel() : null;
  } catch {
    return null;
  }
}
async function executePrompt(code, session) {
  const owner = lifetime;
  if (!owner || !owner.kernel.current || session.isDestroyed())
    return refuse("unavailable", "The selected Jupyter session is no longer available.");
  const execution = owner.execution.current;
  if (!execution)
    return refuse(
      "unavailable",
      "The selected Jupyter session or execution service is unavailable.",
    );

  const generation = session.generation;
  const controller = new AbortController();
  owner.pending.add(controller);
  const release = () => owner.pending.delete(controller);
  try {
    const receipt = await execution.execute({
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
    view = new PromptPanel(() => getActiveSession(window), executePrompt, { window, history });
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
  getKernelProvider,
  getExecutionService,
};
