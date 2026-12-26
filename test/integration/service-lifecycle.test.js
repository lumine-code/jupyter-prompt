const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");

async function flush() {
  for (let index = 0; index < 12; index++) await Promise.resolve();
}

function session(id = "selected-session") {
  return { id, generation: 0, isDestroyed: () => false };
}

function execution(t, result = { status: "ok" }, accepted = true) {
  return {
    execute: t.mock.fn(
      ((value) => () => {
        return Promise.resolve(value);
      })({
        accepted,
        done: Promise.resolve(result),
      }),
    ),
  };
}

describe("standalone prompt service ownership", () => {
  let main;
  let panel;
  let leases;
  beforeEach(async () => {
    leases = [];
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
  });
  afterEach(async () => {
    for (const lease of leases) lease.dispose();
    await lumine.packages.deactivatePackage("jupyter-prompt");
  });
  function provide(name, service) {
    const lease = lumine.packages.serviceHub.provide(name, "1.0.0", service);
    leases.push(lease);
    return lease;
  }
  function open() {
    lumine.commands.dispatch(lumine.workspace.getElement(), "jupyter-prompt:toggle-focus");
    panel = main.getPromptPanel();
    return panel;
  }

  it("publishes its command before constructing the modal", () => {
    assert.equal(main.getPromptPanel(), null);
    assert.equal(open().selectListHost.isVisible(), true);
  });

  it("keeps typed code and history while old same-object edges detach", (t) => {
    const provider = { getActiveKernel: () => session() };
    const execute = execution(t);
    const oldKernel = main.consumeJupyterKernel(provider);
    const oldExecution = main.consumeJupyterExecution(execute);
    open();
    panel.addToHistory("previous()");
    panel.selectList.setQuery("still typing");
    main.consumeJupyterKernel(provider);
    main.consumeJupyterExecution(execute);
    oldKernel.dispose();
    oldExecution.dispose();
    assert.equal(main.getKernelProvider(), provider);
    assert.equal(main.getExecutionService(), execute);
    assert.equal(main.getPromptPanel(), panel);
    assert.equal(panel.selectList.getQuery(), "still typing");
    assert.equal(panel.history[0].code, "previous()");
  });

  it("keeps typed code when execution is unavailable and uses a delivered provider on explicit retry", async (t) => {
    const selected = session();
    provide("jupyter.kernel", { getActiveKernel: () => selected });
    open();
    const lookup = t.mock.method(lumine.packages, "requestService");
    panel.selectList.setQuery("work()");
    const attempt = panel.execute();
    const execute = execution(t);
    provide("jupyter.execution", execute);
    await attempt;

    assert.ok(
      !lookup.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, ["jupyter.execution", "^1.0.0"]),
      ),
    );
    assert.equal(panel.selectListHost.isVisible(), true);
    assert.equal(panel.selectList.getQuery(), "work()");
    assert.equal(panel.history[0].status, "unavailable");

    assert.equal(execute.execute.mock.callCount(), 0);

    await panel.execute();
    assert.equal(execute.execute.mock.callCount(), 1);
    const [request] = execute.execute.mock.calls[0].arguments;
    assert.equal(request?.session, selected);
    assert.equal(request?.generation, 0);
    assert.equal(request?.code, "work()");
    assert.deepEqual(
      panel.history.map(({ status }) => status),
      ["ok", "unavailable"],
    );
    assert.equal(panel.selectListHost.isVisible(), false);
  });

  it("hands off the selected session once before waiting for a receipt", async (t) => {
    const selected = session();
    selected.generation = 4;
    const { promise, resolve } = Promise.withResolvers();
    const execute = {
      execute: t.mock.fn(
        ((value) => () => {
          return value;
        })(promise),
      ),
    };
    const kernelEdge = provide("jupyter.kernel", { getActiveKernel: () => selected });
    const executionEdge = provide("jupyter.execution", execute);
    open();
    panel.selectList.setQuery("work()");
    const run = panel.execute();
    assert.equal(execute.execute.mock.callCount(), 1);
    const request = execute.execute.mock.calls.at(-1).arguments[0];
    assert.equal(request.session, selected);
    assert.equal(request.generation, 4);
    assert.equal(request.code, "work()");

    kernelEdge.dispose();
    executionEdge.dispose();
    selected.generation++;
    const replacement = execution(t);
    provide("jupyter.kernel", { getActiveKernel: () => session("other-session") });
    provide("jupyter.execution", replacement);
    assert.equal(request.signal.aborted, false);
    assert.equal(panel.selectListHost.isVisible(), true);
    assert.equal(panel.selectList.getQuery(), "work()");

    resolve({ accepted: true, done: Promise.resolve({ status: "ok" }) });
    await run;
    assert.equal(execute.execute.mock.callCount(), 1);
    assert.equal(replacement.execute.mock.callCount(), 0);
    assert.equal(panel.history[0].status, "ok");
    assert.equal(panel.selectListHost.isVisible(), false);
  });

  it("aborts an owned execution request on deactivation before a receipt arrives", async () => {
    let signal;
    provide("jupyter.kernel", { getActiveKernel: () => session() });
    provide("jupyter.execution", {
      execute: ({ signal: owned }) => {
        signal = owned;
        return new Promise((resolve) =>
          owned.addEventListener(
            "abort",
            () => resolve({ accepted: false, done: Promise.resolve({ status: "cancelled" }) }),
            { once: true },
          ),
        );
      },
    });
    open();
    const run = panel.run("work()");
    assert.equal(signal.aborted, false);
    await lumine.packages.deactivatePackage("jupyter-prompt");
    await run;
    assert.equal(signal.aborted, true);
    assert.equal(panel.history[0].status, "cancelled");
  });

  it("preserves an accepted unknown outcome after its provider edge retires without replay", async (t) => {
    let finish;
    const execute = {
      execute: t.mock.fn(
        ((value) => () => {
          return Promise.resolve(value);
        })({
          accepted: true,
          done: new Promise((resolve) => {
            finish = resolve;
          }),
        }),
      ),
    };
    const kernelEdge = provide("jupyter.kernel", { getActiveKernel: () => session() });
    const executionEdge = provide("jupyter.execution", execute);
    open();
    const run = panel.run("side_effect()");
    await flush();
    const signal = execute.execute.mock.calls.at(-1).arguments[0].signal;
    kernelEdge.dispose();
    executionEdge.dispose();
    const replacement = execution(t);
    provide("jupyter.execution", replacement);
    assert.equal(signal.aborted, false);
    finish({
      status: "unknown",
      error: { ename: "ExecutionOutcomeUnknown", evalue: "May have run." },
    });
    await run;
    assert.equal(panel.history[0].status, "unknown");
    assert.equal(panel.history[0].error.evalue, "May have run.");
    assert.equal(execute.execute.mock.callCount(), 1);
    assert.equal(replacement.execute.mock.callCount(), 0);
  });

  it("aborts its owned accepted observation when the prompt package deactivates", async (t) => {
    let signal;
    const execute = {
      execute: ({ signal: owned }) => {
        signal = owned;
        return {
          accepted: true,
          done: new Promise((resolve) =>
            owned.addEventListener("abort", () => resolve({ status: "cancelled" }), { once: true }),
          ),
        };
      },
    };
    main.consumeJupyterKernel({ getActiveKernel: () => session() });
    main.consumeJupyterExecution(execute);
    open();
    const run = panel.run("work()");
    await flush();
    main.deactivate();
    const update = t.mock.method(panel.selectList, "setItems", () => {});
    await run;
    assert.equal(signal.aborted, true);
    assert.equal(update.mock.callCount(), 0);
    assert.equal(main.getPromptPanel(), null);
  });

  it("keeps the modal and typed query when execution refuses acceptance", async (t) => {
    main.consumeJupyterKernel({ getActiveKernel: () => session() });
    main.consumeJupyterExecution(execution(t, { status: "unavailable" }, false));
    open();
    panel.selectList.setQuery("work()");
    await panel.execute();
    assert.equal(panel.selectListHost.isVisible(), true);
    assert.equal(panel.selectList.getQuery(), "work()");
  });
});
