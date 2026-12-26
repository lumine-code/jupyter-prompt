const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("prompt provider lifetime", () => {
  let main;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    const pkg = await lumine.packages.activatePackage(path.join(__dirname, "../.."));
    main = pkg.mainModule;
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("jupyter-prompt");
  });

  it("keeps a replacement provider when the old edge is disposed", async (t) => {
    const first = main.consumeJupyterKernel({ getActiveKernel: () => null });
    const getActiveKernel = t.mock.fn(() => null);
    const replacement = main.consumeJupyterKernel({ getActiveKernel });
    const createList = t.mock.method(lumine.workspace, "addSelectList");
    try {
      first.dispose();
      lumine.commands.dispatch(
        lumine.views.getView(lumine.workspace),
        "jupyter-prompt:toggle-focus",
      );
      const list = createList.mock.calls.at(-1).result.getModel();
      list.getQueryEditor().setText("work()");
      await list.runAction("jupyter-prompt:run-prompt");
      assert.ok(getActiveKernel.mock.callCount() > 0);
    } finally {
      replacement.dispose();
    }
  });

  it("keeps a new lease of the same provider when its old lease is disposed", async (t) => {
    const getActiveKernel = t.mock.fn(() => null);
    const provider = { getActiveKernel };
    const first = main.consumeJupyterKernel(provider);
    const replacement = main.consumeJupyterKernel(provider);
    const createList = t.mock.method(lumine.workspace, "addSelectList");
    try {
      first.dispose();
      lumine.commands.dispatch(
        lumine.views.getView(lumine.workspace),
        "jupyter-prompt:toggle-focus",
      );
      const list = createList.mock.calls.at(-1).result.getModel();
      list.getQueryEditor().setText("work()");
      await list.runAction("jupyter-prompt:run-prompt");
      assert.ok(getActiveKernel.mock.callCount() > 0);
    } finally {
      replacement.dispose();
    }
  });
});
