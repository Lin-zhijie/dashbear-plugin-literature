import assert from "node:assert/strict";
import test from "node:test";
import { getSideRailWidth, setSideRailWidth } from "@dashbear/ui-tokens/side-rail";
import { PLUGIN_BRIDGE_PROTOCOL, PostMessageHostBridge } from "../src/ui/embedded-bridge.ts";

test("侧栏仅接受当前宿主实例的宽度，拖动回传一次，宿主广播不回送", () => {
  const sent = [];
  let receive;
  const parent = { postMessage: message => sent.push(message) };
  const previous = globalThis.window;
  globalThis.window = {
    parent,
    addEventListener(type, listener) { if (type === "message") receive = listener; },
    removeEventListener() {},
  };
  const instanceId = "rail-test";
  const bridge = new PostMessageHostBridge({ instanceId });
  try {
    const envelope = { protocol: PLUGIN_BRIDGE_PROTOCOL, instanceId };
    const dispatch = data => receive({ source: parent, data: { ...envelope, ...data } });
    const update = { type: "event", event: "side-rail-width", payload: { width: 418 } };
    sent.length = 0;
    dispatch({ type: "init", payload: { sideRailWidth: 360 } });
    assert.equal(getSideRailWidth(), 360);
    dispatch({ ...update, instanceId: "other" });
    assert.equal(getSideRailWidth(), 360);
    dispatch(update);
    assert.equal(getSideRailWidth(), 418);
    assert.deepEqual(sent, []);
    setSideRailWidth(390);
    assert.deepEqual(sent, [{ ...envelope, ...update, payload: { width: 390 } }]);
  } finally {
    bridge.dispose();
    globalThis.window = previous;
  }
});
