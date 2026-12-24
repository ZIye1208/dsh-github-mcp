// client half 的结构与注入兼容单测：node test/client.test.mjs
//
// 0.4.x 用 Cordis 冒号关联服务键 `remote:xxx`，0.2.2-rc.5 ~ 0.3.x 只认 `remote.xxx`。
// 客户端两套依赖各起一个等待分支，只挂载一次；本文件用假 ctx 模拟两种就绪顺序。

import test from "node:test";
import assert from "node:assert/strict";

let definition;
globalThis.window = {
  __ModuleLoader__: {
    load(def) {
      definition = def;
    },
  },
};

const React = {
  createElement: () => null,
  useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
  useCallback: (fn) => fn,
  useRef: (initial) => ({ current: initial }),
  useEffect: () => {},
};

const requireFn = (name) => {
  if (name === "react") return React;
  throw new Error(`unexpected require("${name}")`);
};

const MODERN = ["remote:credentials", "remote:settings", "remote:mcpManager"];
const LEGACY = ["remote.credentials", "remote.settings", "remote.mcpManager"];

function makeRuntime({ sync = false } = {}) {
  const calls = [];
  const registered = [];
  const effects = [];
  const slots = { injectName: null };
  let dictionary = null;

  const ctx = {
    inject(names, callback) {
      const fiber = {
        names: [...names],
        callback,
        disposed: 0,
        dispose() {
          this.disposed += 1;
        },
      };
      calls.push(fiber);
      if (sync && names[0] === MODERN[0]) callback(ctx);
      return fiber;
    },
    locale: {
      bind: () => (key) => dictionary?.[key] ?? `T:${key}`,
      register: (_ns, table) => {
        dictionary = table.zh;
        return () => {
          dictionary = null;
        };
      },
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === "function") effects.push(dispose);
      return () => {};
    },
    slots: {
      inject(name, fn) {
        slots.injectName = name;
        fn();
        return () => {};
      },
      register(options, component) {
        registered.push({ options, component });
        return () => {};
      },
    },
  };
  return { ctx, calls, registered, effects, slots };
}

async function getExports() {
  await import("../lib/client.js");
  assert.ok(definition, "window.__ModuleLoader__.load was not called");
  assert.equal(definition.id, "dsh-github-mcp");
  assert.equal(typeof definition.factory, "function");
  return definition.factory(requireFn);
}

function assertSection(registered, slots) {
  assert.equal(slots.injectName, "settings.section");
  assert.equal(registered.length, 1, "expected exactly one settings section registration");
  const { options, component } = registered[0];
  assert.equal(options.name, "settings.section");
  assert.equal(options.id, "github-mcp");
  assert.equal(options.order, 16);
  assert.equal(options.locale, "dsh-github-mcp");
  assert.equal(typeof options.label, "function");
  assert.equal(options.label(), "GitHub MCP");
  assert.equal(typeof component, "function");
}

test("根注入只声明稳定服务，不静态依赖某一版关联服务键", async () => {
  const exports = await getExports();
  assert.deepEqual(exports.inject, ["slots", "locale", "remote"]);
  assert.equal(typeof exports.apply, "function");
});

test("0.4.x 冒号命名空间先就绪：挂载一次并回收旧键等待分支", async () => {
  const exports = await getExports();
  const runtime = makeRuntime();
  exports.apply(runtime.ctx);

  assert.equal(runtime.calls.length, 2);
  assert.deepEqual(runtime.calls[0].names, MODERN);
  assert.deepEqual(runtime.calls[1].names, LEGACY);

  runtime.calls[0].callback(runtime.ctx);
  assertSection(runtime.registered, runtime.slots);
  assert.equal(runtime.calls[0].disposed, 0);
  assert.equal(runtime.calls[1].disposed, 1, "losing legacy wait must be disposed");

  // 即使旧键分支迟到再触发，也不得二次注册。
  runtime.calls[1].callback(runtime.ctx);
  assert.equal(runtime.registered.length, 1);
});

test("0.3.x 点号命名空间先就绪：同样挂载一次并回收冒号等待分支", async () => {
  const exports = await getExports();
  const runtime = makeRuntime();
  exports.apply(runtime.ctx);

  runtime.calls[1].callback(runtime.ctx);
  assertSection(runtime.registered, runtime.slots);
  assert.equal(runtime.calls[1].disposed, 0);
  assert.equal(runtime.calls[0].disposed, 1, "losing modern wait must be disposed");

  runtime.calls[0].callback(runtime.ctx);
  assert.equal(runtime.registered.length, 1);
});

test("等待分支同步就绪时不会继续创建第二个分支", async () => {
  const exports = await getExports();
  const runtime = makeRuntime({ sync: true });
  exports.apply(runtime.ctx);

  assert.equal(runtime.calls.length, 1);
  assert.deepEqual(runtime.calls[0].names, MODERN);
  assertSection(runtime.registered, runtime.slots);
});
