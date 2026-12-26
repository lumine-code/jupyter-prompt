const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("prompt history across workspace windows", () => {
  let main;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("jupyter-prompt")).mainModule;
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("jupyter-prompt");
    await lumine.workspace.discardEditorWindows();
  });

  it("runs on the prompt window's document without borrowing a session from another window", async (t) => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    const item = lumine.workspace.buildTextEditor();
    extra.getEditorContainer().getActivePane().activateItem(item);
    const local = { id: "local", generation: 3, isDestroyed: () => false };
    const global = { ...local, id: "other-window" };
    const provider = {
      getActiveKernel: t.mock.fn(
        ((value) => () => {
          return value;
        })(global),
      ),
      getKernelForItem: t.mock.fn(
        (
          (values) => () =>
            values.shift()
        )([local, null]),
      ),
    };
    const execute = t.mock.fn(
      ((value) => () => {
        return Promise.resolve(value);
      })({
        accepted: true,
        done: Promise.resolve({ status: "ok" }),
      }),
    );
    const sessionLease = main.consumeJupyterKernel(provider);
    const executionLease = main.consumeJupyterExecution({ execute });
    try {
      lumine.commands.dispatch(extra.getElement(), "jupyter-prompt:toggle-focus");
      const panel = main.getPromptPanel();
      await panel.run("work()");
      await panel.run("no_local_kernel()");
      assert.deepEqual(
        provider.getKernelForItem.mock.calls.map((call) => call.arguments),
        [[item], [item]],
      );
      assert.equal(provider.getActiveKernel.mock.callCount(), 0);
      assert.equal(execute.mock.callCount(), 1);
      assert.equal(execute.mock.calls.at(0).arguments[0].session, local);
      assert.equal(execute.mock.calls.at(0).arguments[0].generation, 3);
      assert.deepEqual(
        panel.history.map((entry) => entry.code),
        ["work()"],
      );
    } finally {
      executionLease.dispose();
      sessionLease.dispose();
      item.destroy();
    }
  });
  it("owns one local host per window while sharing history and entry identities", async () => {
    lumine.commands.dispatch(lumine.workspace.getElement(), "jupyter-prompt:toggle-focus");
    const first = main.getPromptPanel();
    first.addToHistory("first entry");
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    lumine.commands.dispatch(extra.getElement(), "jupyter-prompt:toggle-focus");
    const second = main.getPromptPanel();
    assert.notEqual(second, first);
    assert.equal(second.selectList.getElement().ownerDocument, extra.getDocument());
    assert.equal(second.history, first.history);
    second.addToHistory("second entry");
    await lumine.views.getNextUpdatePromise();
    assert.deepEqual(
      first.selectList.getItems().map((entry) => entry.code),
      ["second entry", "first entry"],
    );
    assert.deepEqual(
      first.history.map((entry) => entry.id),
      [2, 1],
    );
    await lumine.workspace.closeEditorWindow(extra);
    assert.equal(second.destroyed, true);
    lumine.commands.dispatch(lumine.workspace.getElement(), "jupyter-prompt:toggle-focus");
    assert.equal(main.getPromptPanel(), first);
    assert.equal(first.history.length, 2);
  });
  it("hides an already focused auxiliary prompt from the same command", async () => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    lumine.commands.dispatch(extra.getElement(), "jupyter-prompt:toggle-focus");
    const panel = main.getPromptPanel();
    await panel.selectListHost.show();
    panel.selectList.getQueryEditor().getElement().focus();
    lumine.commands.dispatch(extra.getElement(), "jupyter-prompt:toggle-focus");
    assert.equal(panel.selectListHost.isVisible(), false);
  });
});
