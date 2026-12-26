const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const PromptPanel = require("../../lib/prompt-panel");
const path = require("node:path");

describe("Jupyter prompt item actions", () => {
  let panel;

  let keymaps;
  beforeEach(() => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    keymaps = lumine.keymaps.add(
      "jupyter-prompt-tests",
      lumine.keymaps.readKeymap(path.resolve(__dirname, "../../keymaps/main.json")),
    );
    panel = new PromptPanel(
      () => null,
      () => Promise.resolve({ accepted: false, done: Promise.resolve({ status: "unavailable" }) }),
    );
  });
  afterEach(() => {
    panel.destroy();
    keymaps.dispose();
  });

  it("switches the displayed Enter action between history and the typed prompt", async () => {
    await panel.selectListHost.show();
    panel.addToHistory("import numpy");
    await panel.selectList.selectIndex(0);
    let actions = panel.selectList.getAvailableActions();
    let byCommand = new Map(actions.map((action) => [action.command, action]));

    const run = byCommand.get("jupyter-prompt:run-history-entry");
    assert.equal(run.name, "Run History Entry");
    assert.equal(run.description, "Run the selected entry on the current kernel.");
    assert.equal(run.primary, true);

    const recall = byCommand.get("jupyter-prompt:recall-history-entry");
    assert.equal(recall.name, "Recall History Entry");
    assert.equal(
      recall.description,
      "Put the selected entry back in the prompt to edit before running it.",
    );
    assert.deepEqual(recall.keystrokes, ["shift-enter"]);

    // Chrome and the workspace-level toggle stay out.
    assert.equal(byCommand.has("core:confirm"), false);
    assert.equal(byCommand.has("jupyter-prompt:toggle-focus"), false);

    panel.selectList.getQueryEditor().setText("1 + 1");
    panel.selectList.selectNone();
    actions = panel.selectList.getAvailableActions();
    byCommand = new Map(actions.map((action) => [action.command, action]));
    assert.deepEqual(
      [...byCommand.keys()],
      ["jupyter-prompt:run-prompt", "select-list:toggle-keep-open"],
    );
    assert.equal(
      byCommand.get("jupyter-prompt:run-prompt").description,
      "Run the typed prompt on the current kernel.",
    );
    assert.equal(byCommand.get("jupyter-prompt:run-prompt").context, "dialog");
    assert.equal(byCommand.get("jupyter-prompt:run-prompt").primary, true);

    panel.selectList.getQueryEditor().setText("   ");
    panel.selectList.selectNone();
    assert.deepEqual(
      panel.selectList.getAvailableActions().map((action) => action.command),
      ["select-list:toggle-keep-open"],
    );
  });

  it("leaves Enter bound to the chrome, so it still confirms inside the actions list", () => {
    // The actions list wears the panel's own classes, so a package binding on
    // Enter would follow it in and run a history entry instead of the action
    // under the cursor. The panel binds nothing on Enter for that reason.
    panel.selectListHost.getPanel();
    const bindings = lumine.keymaps.findKeyBindings({
      keystrokes: "enter",
      target: panel.selectList.getQueryEditor().element,
    });

    assert.equal(bindings[0].command, "core:confirm");
  });

  it("runs the action against the panel's selection", async () => {
    panel.addToHistory("import numpy");
    panel.selectListHost.show();
    await panel.selectList.selectIndex(0);

    await panel.selectListHost.showActions();
    assert.deepEqual(lumine.workspace.getModalTrail(), ["Prompt History", "Actions"]);

    lumine.workspace.popModal();
    await panel.selectList.runAction("jupyter-prompt:recall-history-entry");

    assert.equal(panel.selectList.getQuery(), "import numpy");
    assert.ok(panel.selectListHost.isVisible());
  });

  it("runs the typed-prompt action once", async (t) => {
    panel.selectListHost.show();
    panel.selectList.getQueryEditor().setText("1 + 1");
    panel.selectList.selectNone();
    const execute = t.mock.method(panel, "execute", () => {});

    await panel.selectListHost.showActions();
    lumine.workspace.popModal();
    await panel.selectList.runAction("jupyter-prompt:run-prompt");

    assert.equal(execute.mock.callCount(), 1);
  });
});
