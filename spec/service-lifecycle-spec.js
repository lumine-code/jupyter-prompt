const path = require("node:path");

async function flush() {
  for (let index = 0; index < 12; index++) await Promise.resolve();
}

function session(id = "selected-session") {
  return { id, generation: 0, isDestroyed: () => false };
}

function execution(result = { status: "ok" }, accepted = true) {
  return {
    execute: jasmine.createSpy("execute explicit session").and.resolveTo({
      accepted,
      done: Promise.resolve(result),
    }),
  };
}

describe("standalone prompt service ownership", () => {
  let main;
  let panel;
  let leases;
  beforeEach(async () => {
    leases = [];
    jasmine.attachToDOM(lumine.views.getView(lumine.workspace));
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, ".."))).mainModule;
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
    expect(main.getPromptPanel()).toBeNull();
    expect(open().selectListHost.isVisible()).toBe(true);
  });

  it("keeps typed code and history while old same-object edges detach", () => {
    const provider = { getActiveKernel: () => session() };
    const execute = execution();
    const oldKernel = main.consumeJupyterKernel(provider);
    const oldExecution = main.consumeJupyterExecution(execute);
    open();
    panel.addToHistory("previous()");
    panel.selectList.setQuery("still typing");
    main.consumeJupyterKernel(provider);
    main.consumeJupyterExecution(execute);
    oldKernel.dispose();
    oldExecution.dispose();
    expect(main.getKernelProvider()).toBe(provider);
    expect(main.getExecutionService()).toBe(execute);
    expect(main.getPromptPanel()).toBe(panel);
    expect(panel.selectList.getQuery()).toBe("still typing");
    expect(panel.history[0].code).toBe("previous()");
  });

  it("keeps typed code when execution is unavailable and uses a delivered provider on explicit retry", async () => {
    const selected = session();
    provide("jupyter.kernel", { getActiveKernel: () => selected });
    open();
    const lookup = spyOn(lumine.packages, "requestService").and.callThrough();
    panel.selectList.setQuery("work()");
    const attempt = panel.execute();
    const execute = execution();
    provide("jupyter.execution", execute);
    await attempt;

    expect(lookup).not.toHaveBeenCalledWith("jupyter.execution", "^1.0.0");
    expect(panel.selectListHost.isVisible()).toBe(true);
    expect(panel.selectList.getQuery()).toBe("work()");
    expect(panel.history[0].status).toBe("unavailable");

    expect(execute.execute).not.toHaveBeenCalled();

    await panel.execute();
    expect(execute.execute).toHaveBeenCalledTimes(1);
    const [request] = execute.execute.calls.argsFor(0);
    expect(request?.session).toBe(selected);
    expect(request?.generation).toBe(0);
    expect(request?.code).toBe("work()");
    expect(panel.history.map(({ status }) => status)).toEqual(["ok", "unavailable"]);
    expect(panel.selectListHost.isVisible()).toBe(false);
  });

  it("hands off the selected session once before waiting for a receipt", async () => {
    const selected = session();
    selected.generation = 4;
    const { promise, resolve } = Promise.withResolvers();
    const execute = {
      execute: jasmine.createSpy("receive explicit session").and.returnValue(promise),
    };
    const kernelEdge = provide("jupyter.kernel", { getActiveKernel: () => selected });
    const executionEdge = provide("jupyter.execution", execute);
    open();
    panel.selectList.setQuery("work()");
    const run = panel.execute();
    expect(execute.execute).toHaveBeenCalledTimes(1);
    const request = execute.execute.calls.mostRecent().args[0];
    expect(request.session).toBe(selected);
    expect(request.generation).toBe(4);
    expect(request.code).toBe("work()");

    kernelEdge.dispose();
    executionEdge.dispose();
    selected.generation++;
    const replacement = execution();
    provide("jupyter.kernel", { getActiveKernel: () => session("other-session") });
    provide("jupyter.execution", replacement);
    expect(request.signal.aborted).toBe(false);
    expect(panel.selectListHost.isVisible()).toBe(true);
    expect(panel.selectList.getQuery()).toBe("work()");

    resolve({ accepted: true, done: Promise.resolve({ status: "ok" }) });
    await run;
    expect(execute.execute).toHaveBeenCalledTimes(1);
    expect(replacement.execute).not.toHaveBeenCalled();
    expect(panel.history[0].status).toBe("ok");
    expect(panel.selectListHost.isVisible()).toBe(false);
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
    expect(signal.aborted).toBe(false);
    await lumine.packages.deactivatePackage("jupyter-prompt");
    await run;
    expect(signal.aborted).toBe(true);
    expect(panel.history[0].status).toBe("cancelled");
  });

  it("preserves an accepted unknown outcome after its provider edge retires without replay", async () => {
    let finish;
    const execute = {
      execute: jasmine.createSpy("execute once").and.resolveTo({
        accepted: true,
        done: new Promise((resolve) => {
          finish = resolve;
        }),
      }),
    };
    const kernelEdge = provide("jupyter.kernel", { getActiveKernel: () => session() });
    const executionEdge = provide("jupyter.execution", execute);
    open();
    const run = panel.run("side_effect()");
    await flush();
    const signal = execute.execute.calls.mostRecent().args[0].signal;
    kernelEdge.dispose();
    executionEdge.dispose();
    const replacement = execution();
    provide("jupyter.execution", replacement);
    expect(signal.aborted).toBe(false);
    finish({
      status: "unknown",
      error: { ename: "ExecutionOutcomeUnknown", evalue: "May have run." },
    });
    await run;
    expect(panel.history[0].status).toBe("unknown");
    expect(panel.history[0].error.evalue).toBe("May have run.");
    expect(execute.execute).toHaveBeenCalledTimes(1);
    expect(replacement.execute).not.toHaveBeenCalled();
  });

  it("aborts its owned accepted observation when the prompt package deactivates", async () => {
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
    const update = spyOn(panel.selectList, "setItems");
    await run;
    expect(signal.aborted).toBe(true);
    expect(update).not.toHaveBeenCalled();
    expect(main.getPromptPanel()).toBeNull();
  });

  it("keeps the modal and typed query when execution refuses acceptance", async () => {
    main.consumeJupyterKernel({ getActiveKernel: () => session() });
    main.consumeJupyterExecution(execution({ status: "unavailable" }, false));
    open();
    panel.selectList.setQuery("work()");
    await panel.execute();
    expect(panel.selectListHost.isVisible()).toBe(true);
    expect(panel.selectList.getQuery()).toBe("work()");
  });
});
