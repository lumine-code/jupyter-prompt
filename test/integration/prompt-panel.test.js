const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const PromptPanel = require("../../lib/prompt-panel");

// The prompt is a REPL prompt on top of a select list: the query editor
// holds code to execute, and the list below is the execution history. The
// history filters like every other picker, but nothing is auto-selected, so
// Enter executes the typed code unless a row was chosen explicitly, in which
// case it re-runs that row.
describe("Jupyter prompt panel", () => {
  let panel;
  let kernel;
  let executedCodes;
  let execResult;
  let executePrompt;

  beforeEach(() => {
    executedCodes = [];
    execResult = { status: "ok" };
    kernel = { id: "session-python" };
    executePrompt = (code) => {
      executedCodes.push(code);
      return Promise.resolve({ accepted: true, done: Promise.resolve(execResult) });
    };
    panel = new PromptPanel(
      () => kernel,
      (code, session) => executePrompt(code, session),
    );
  });

  afterEach(() => {
    panel.destroy();
  });

  it("lists the whole history, newest first, while the query is empty", () => {
    panel.addToHistory("first");
    panel.addToHistory("second");

    assert.deepEqual(
      panel.selectList.getItems().map((entry) => entry.code),
      ["second", "first"],
    );
    assert.equal(panel.selectList.getSelectedItem(), null);
  });

  it("keeps a repeated execution as its own entry", async () => {
    panel.selectList.getQueryEditor().setText("1 + 1");
    await panel.execute();
    panel.selectList.getQueryEditor().setText("1 + 1");
    await panel.execute();

    // A history records what happened: two runs are two entries, each with its
    // own outcome and time.
    assert.deepEqual(
      panel.history.map((entry) => entry.code),
      ["1 + 1", "1 + 1"],
    );
    assert.notEqual(panel.history[0], panel.history[1]);
    assert.notEqual(panel.history[0].id, panel.history[1].id);
  });

  it("returns to the prompt when a move steps off either end of the history", async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    panel.selectListHost.show();
    panel.addToHistory("first");
    panel.addToHistory("second");
    const editor = panel.selectList.getQueryEditor().element;
    const selected = () => panel.selectList.getSelectedItem()?.code ?? null;

    // Down walks in from the prompt, top to bottom...
    lumine.commands.dispatch(editor, "core:move-down");
    assert.equal(selected(), "second");
    lumine.commands.dispatch(editor, "core:move-down");
    assert.equal(selected(), "first");

    // ...steps off the bottom back to the prompt, where Enter runs what is
    // typed, and carries on into the top from there.
    lumine.commands.dispatch(editor, "core:move-down");
    assert.equal(selected(), null);
    lumine.commands.dispatch(editor, "core:move-down");
    assert.equal(selected(), "second");

    // Up is the same cycle in reverse.
    lumine.commands.dispatch(editor, "core:move-up");
    assert.equal(selected(), null);
    lumine.commands.dispatch(editor, "core:move-up");
    assert.equal(selected(), "first");
    lumine.commands.dispatch(editor, "core:move-up");
    assert.equal(selected(), "second");
  });

  it("filters the history to entries matching the query and highlights the match", async () => {
    panel.addToHistory("print(value)");
    panel.addToHistory("import numpy");

    panel.selectList.getQueryEditor().setText("num");
    await panel.selectList.refresh();

    assert.deepEqual(
      panel.selectList.getDisplayedItems().map((entry) => entry.code),
      ["import numpy"],
    );
    assert.equal(panel.selectList.getSelectedItem(), null);

    const matched = Array.from(
      panel.selectList.getElement().querySelectorAll(".list-group .character-match"),
      (el) => el.textContent,
    );
    assert.equal(matched.join(""), "num");
  });

  it("badges each row with its age and outcome on the right, outcome outermost", async () => {
    execResult = { status: "error", error: { ename: "NameError", evalue: "x" } };
    panel.selectList.getQueryEditor().setText("x");
    await panel.execute();
    await panel.selectList.refresh();

    const row = panel.selectList.getElement().querySelector(".prompt-history-item");
    const trailing = row.querySelector(".trailing-block");
    const status = trailing.querySelector(".prompt-status");
    const time = trailing.querySelector(".prompt-time");

    assert.equal(status.classList.contains("badge-error"), true);
    assert.equal(status.classList.contains("icon-x"), true);
    assert.equal(status.title, "NameError: x");
    assert.equal(
      time.textContent,
      new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(0, "second"),
    );
    // The outcome holds the right edge, with the age inside it.
    assert.deepEqual(Array.from(trailing.children), [time, status]);
  });

  it("dates an entry by how long ago it ran, not by the clock", async () => {
    panel.addToHistory("import numpy");
    panel.history[0].timestamp = new Date(Date.now() - 120000);
    await panel.selectList.setItems(panel.history);

    const time = panel.selectList.getElement().querySelector(".prompt-time");

    assert.equal(
      time.textContent,
      new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-2, "minute"),
    );
  });

  it("confirms an empty selection by executing instead of recalling", async (t) => {
    t.mock.method(panel, "execute", () => {});
    panel.addToHistory("import numpy");
    await panel.selectList.setQuery("num");

    await panel.selectList.confirmSelection();

    assert.ok(panel.execute.mock.callCount() > 0);
  });

  it("runs the selection through its own command, so the key is an action", async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    panel.selectListHost.show();
    panel.addToHistory("import numpy");
    await panel.selectList.selectIndex(0);

    await lumine.commands.dispatch(
      panel.selectList.getQueryEditor().element,
      "jupyter-prompt:run-history-entry",
    );
    await panel.selectList.refresh();

    assert.deepEqual(executedCodes, ["import numpy"]);
    assert.ok(!panel.selectListHost.isVisible());
  });

  it("keeps the history command scoped to a selected entry", async (t) => {
    t.mock.method(panel, "execute", () => {});
    panel.selectList.getQueryEditor().setText("1 + 1");

    await lumine.commands.dispatch(
      panel.selectList.getQueryEditor().element,
      "jupyter-prompt:run-history-entry",
    );

    assert.equal(panel.execute.mock.callCount(), 0);
  });

  it("runs the typed prompt through its semantic command", async (t) => {
    t.mock.method(panel, "execute", () => {});
    panel.selectListHost.getPanel();
    panel.selectList.getQueryEditor().setText("1 + 1");

    await lumine.commands.dispatch(
      panel.selectList.getQueryEditor().element,
      "jupyter-prompt:run-prompt",
    );

    assert.equal(panel.execute.mock.callCount(), 1);
  });

  it("re-runs a confirmed entry and closes the panel", async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    panel.selectListHost.show();
    panel.addToHistory("import numpy");
    await panel.selectList.selectIndex(0);

    await panel.selectList.confirmSelection();
    await panel.selectList.refresh();

    assert.deepEqual(executedCodes, ["import numpy"]);
    assert.ok(!panel.selectListHost.isVisible());
    // The re-run is logged in its own right, above the entry it came from.
    assert.deepEqual(
      panel.history.map((entry) => entry.code),
      ["import numpy", "import numpy"],
    );
  });

  it("recalls the selected entry into the prompt without running it", async () => {
    panel.addToHistory("import numpy");
    await panel.selectList.selectIndex(0);

    await panel.recallSelection();

    assert.equal(panel.selectList.getQuery(), "import numpy");
    assert.deepEqual(executedCodes, []);
    // The selection is dropped, so Enter runs the prompt rather than the entry
    // it was recalled from. The recalled code matches itself, so the entry
    // stays visible.
    assert.equal(panel.selectList.getSelectedItem(), null);
    assert.deepEqual(
      panel.selectList.getDisplayedItems().map((entry) => entry.code),
      ["import numpy"],
    );
  });

  it("keeps typed and history executions available for repeated use", async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await panel.selectListHost.show();
    await panel.selectList.runAction("select-list:toggle-keep-open");
    await panel.selectList.setQuery("1 + 1");
    await panel.selectList.selectNone();
    await panel.selectList.runAction("jupyter-prompt:run-prompt");

    assert.equal(panel.selectListHost.isVisible(), true);
    await panel.selectList.selectItem(panel.history[0]);
    await panel.selectList.runAction("jupyter-prompt:run-history-entry");

    assert.deepEqual(executedCodes, ["1 + 1", "1 + 1"]);
    assert.equal(panel.selectListHost.isVisible(), true);
    assert.equal(
      panel.history.every((entry) => entry.status === "ok"),
      true,
    );
  });

  it("uses the captured closing mode when execution acceptance arrives later", async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    let accept;
    executePrompt = () => new Promise((resolve) => (accept = resolve));
    await panel.selectListHost.show();
    await panel.selectList.runAction("select-list:toggle-keep-open");
    await panel.selectList.setQuery("pending()");
    const running = panel.selectList.runAction("jupyter-prompt:run-prompt");
    for (let tick = 0; tick < 20 && !accept; tick++) await Promise.resolve();
    assert.equal(typeof accept, "function");
    await panel.selectList.setKeepOpen(false);
    accept({ accepted: true, done: Promise.resolve({ status: "ok" }) });
    await running;

    assert.equal(panel.selectListHost.isVisible(), true);
    assert.equal(panel.history[0].status, "ok");
  });

  it("recalls nothing when no entry is selected", () => {
    panel.addToHistory("import numpy");
    panel.selectList.getQueryEditor().setText("num");

    panel.recallSelection();

    assert.equal(panel.selectList.getQuery(), "num");
  });

  it("executes the query, closes the panel, and restores the full history view", async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    panel.selectListHost.show();
    panel.selectList.getQueryEditor().setText("1 + 1");

    await panel.execute();

    assert.deepEqual(executedCodes, ["1 + 1"]);
    assert.deepEqual(
      panel.history.map((entry) => [entry.code, entry.status]),
      [["1 + 1", "ok"]],
    );
    // Running typed code closes the panel for the same reason re-running an
    // entry does: the point of running it is to see its output. The prompt
    // goes with it, so the next open lists the whole history.
    assert.ok(!panel.selectListHost.isVisible());
    assert.deepEqual(panel.selectList.getItems(), panel.history);

    // And the next open lists all of it rather than staying filtered to the
    // thing just run, because the list clears its query whenever it opens.
    panel.selectListHost.show();
    assert.equal(panel.selectList.getQuery(), "");
  });

  it("keeps the panel and the typed code when there is no kernel to run on", async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    kernel = null;
    panel.selectListHost.show();
    panel.selectList.getQueryEditor().setText("1 + 1");

    await panel.execute();

    assert.deepEqual(
      lumine.notifications.getNotifications().map((n) => n.getMessage()),
      ["Start or select a Jupyter kernel before running the prompt."],
    );
    assert.ok(panel.selectListHost.isVisible());
    assert.equal(panel.selectList.getQuery(), "1 + 1");
    assert.deepEqual(panel.history, []);
  });

  it("records a failed execution on its history entry", async () => {
    execResult = { status: "error", error: { ename: "NameError", evalue: "x" } };
    panel.selectList.getQueryEditor().setText("x");

    await panel.execute();

    assert.equal(panel.history[0].status, "error");
    assert.deepEqual(panel.history[0].error, { ename: "NameError", evalue: "x" });
  });

  it("records a rejected execution instead of leaving its history entry running", async () => {
    executePrompt = () => Promise.reject(new Error("Kernel connection lost"));
    await panel.run("work()");
    assert.equal(panel.history[0].status, "error");
    assert.equal(panel.history[0].error.evalue, "Kernel connection lost");
  });

  it("records a synchronous failure from a revoked kernel wrapper", async () => {
    executePrompt = () => {
      throw new Error("Kernel wrapper destroyed");
    };
    await panel.run("work()");
    assert.equal(panel.history[0].status, "error");
    assert.equal(panel.history[0].error.evalue, "Kernel wrapper destroyed");
  });

  it("does not render a late result after the prompt is destroyed", async (t) => {
    let resolve;
    executePrompt = () =>
      new Promise((res) => {
        resolve = res;
      });
    const execution = panel.run("work()");
    panel.destroy();
    const update = t.mock.method(panel.selectList, "setItems", () => {});
    resolve({ accepted: true, done: Promise.resolve({ status: "ok" }) });
    await execution;
    assert.equal(update.mock.callCount(), 0);
    assert.equal(panel.history[0].status, "ok");
  });

  it("does not send code after destruction", async () => {
    panel.destroy();
    await panel.run("side_effect()");
    assert.deepEqual(executedCodes, []);
  });

  it("records an unknown execution outcome distinctly from a kernel error", async () => {
    execResult = { status: "unknown" };
    await panel.run("work()");
    assert.equal(panel.history[0].status, "unknown");
    assert.ok(panel.history[0].error.evalue.includes("unknown"));
  });
});
