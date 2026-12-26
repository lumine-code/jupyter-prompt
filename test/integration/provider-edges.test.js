const { beforeEach, describe, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { CompositeDisposable, Disposable } = require("lumine");

beforeEach((t) => {
  for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
    if (!(typeof lumine.shell[method]?.mock?.callCount === "function"))
      t.mock.method(lumine.shell, method, async () => {});
  if (!(typeof lumine.application.openWindow?.mock?.callCount === "function"))
    t.mock.method(lumine.application, "openWindow", async () => {});
});

describe("Jupyter prompt independent service edges", () => {
  let main, leases;
  beforeEach(async () => {
    leases = [];
    if (lumine.packages.isPackageLoaded("jupyter-prompt"))
      await lumine.packages.unloadPackage("jupyter-prompt");
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("jupyter-prompt")).mainModule;
  });
  afterEach(async () => {
    for (const lease of leases) lease.dispose();
    if (lumine.packages.isPackageLoaded("jupyter-prompt"))
      await lumine.packages.unloadPackage("jupyter-prompt");
  });
  function provide(name, service) {
    const lease = lumine.packages.serviceHub.provide(name, "1.0.0", service);
    leases.push(lease);
    return lease;
  }
  function session(id) {
    return { id, generation: 0, isDestroyed: () => false };
  }
  function execution(t) {
    return {
      execute: t.mock.fn(
        ((value) => () => {
          return Promise.resolve(value);
        })({
          accepted: true,
          done: Promise.resolve({ status: "ok" }),
        }),
      ),
    };
  }
  async function run() {
    await lumine.commands.dispatch(lumine.workspace.getElement(), "jupyter-prompt:toggle-focus");
    const panel = main.getPromptPanel();
    panel.selectList.setQuery("6 * 7");
    panel.selectList.selectNone();
    await panel.selectList.runAction("jupyter-prompt:run-prompt");
    return panel;
  }
  for (const field of ["kernel", "execution"]) {
    it(`runs a new prompt through the live ${field} fallback during provider retirement`, async (t) => {
      const currentSession = session("current-session");
      const live = {
        kernel: { getActiveKernel: () => currentSession },
        execution: execution(t),
      };
      const retiring = {
        kernel: {
          getActiveKernel: t.mock.fn(
            ((value) => () => {
              return value;
            })(session("retiring-session")),
          ),
        },
        execution: execution(t),
      };
      const hub = lumine.packages.serviceHub;
      const publications = { registrations: new CompositeDisposable() };
      const earlierService = "spec.before-prompt-provider";
      let panel;
      let runDuringRetirement;
      leases.push(
        publications.registrations,
        hub.consume(
          earlierService,
          "1.0.0",
          () =>
            new Disposable(() => {
              runDuringRetirement = panel?.execute();
            }),
        ),
      );
      provide("jupyter.kernel", live.kernel);
      provide("jupyter.execution", live.execution);
      hub.provideForActivation(earlierService, { "1.0.0": {} }, publications);
      hub.provideForActivation(`jupyter.${field}`, { "1.0.0": retiring[field] }, publications);

      await lumine.commands.dispatch(lumine.workspace.getElement(), "jupyter-prompt:toggle-focus");
      panel = main.getPromptPanel();
      panel.selectList.setQuery("6 * 7");
      publications.registrations.dispose();
      await runDuringRetirement;

      assert.equal(retiring.kernel.getActiveKernel.mock.callCount(), 0);
      assert.equal(retiring.execution.execute.mock.callCount(), 0);
      assert.equal(live.execution.execute.mock.callCount(), 1);
      const [request] = live.execution.execute.mock.calls[0].arguments;
      assert.equal(request?.session, currentSession);
      assert.equal(request?.generation, 0);
      assert.equal(request?.code, "6 * 7");
      assert.equal(panel.history[0]?.status, "ok");
    });

    for (const removed of ["newer", "older", "neither"]) {
      it(`${field} ${removed === "newer" ? "returns to its earlier live facade" : "retains its latest live facade"} when ${removed} edge is withdrawn`, async (t) => {
        const firstSession = session("first-session");
        const secondSession = session("second-session");
        const firstExecution = execution(t);
        const secondExecution = execution(t);
        let older, newer, expectedSession, expectedExecution;
        if (field === "kernel") {
          provide("jupyter.execution", firstExecution);
          older = provide("jupyter.kernel", { getActiveKernel: () => firstSession });
          newer = provide("jupyter.kernel", { getActiveKernel: () => secondSession });
          expectedSession = removed === "newer" ? firstSession : secondSession;
          expectedExecution = firstExecution;
        } else {
          provide("jupyter.kernel", { getActiveKernel: () => firstSession });
          older = provide("jupyter.execution", firstExecution);
          newer = provide("jupyter.execution", secondExecution);
          expectedSession = firstSession;
          expectedExecution = removed === "newer" ? firstExecution : secondExecution;
        }
        if (removed === "older") older.dispose();
        if (removed === "newer") newer.dispose();
        const panel = await run();
        assert.equal(expectedExecution.execute.mock.callCount(), 1);
        if (expectedExecution.execute.mock.callCount() > 0) {
          const request = expectedExecution.execute.mock.calls.at(-1).arguments[0];
          assert.equal(request.session, expectedSession);
          assert.equal(request.generation, 0);
          assert.equal(request.code, "6 * 7");
        }
        assert.equal(panel.history.length, 1);
        assert.equal(panel.history[0]?.status, "ok");
        assert.equal(panel.selectListHost.isVisible(), false);
        if (field === "execution")
          assert.equal(
            (expectedExecution === firstExecution
              ? secondExecution
              : firstExecution
            ).execute.mock.callCount(),
            0,
          );
      });
    }
  }
});
